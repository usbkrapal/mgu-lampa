/* Root -> service-UID launcher of the Lampa backend (lampa-backend-launch).
 * Fork of pllanaio/mgu-browser native/backend_launch.c (MIT, Copyright (c)
 * 2026 Leon Pllana and contributors; see THIRD_PARTY_NOTICES.md).
 * Changes: every path and the UID come from paths.h (generated from
 * src/shared/identity.json); the environment of the backend is rebuilt from
 * a fixed allow-list (no NODE_OPTIONS/LD_PRELOAD or other inherited values);
 * the engine root and server.js are validated before exec; descriptors above
 * the status pipe (fd 3) are closed.
 * PR_SET_NO_NEW_PRIVS is deliberately NOT set: Chromium's setuid
 * chrome-sandbox (root 4755, checked by runtime/setup.js) needs it. */
#define _GNU_SOURCE
#include <grp.h>
#include <errno.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <limits.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>
#include "paths.h"
#define WORK_MIB 384UL
#define APP_UID_MIN 12203U
#define APP_UID_MAX 65535U
static int root_directory(const char *name) {
    struct stat st;
    return !lstat(name,&st)&&S_ISDIR(st.st_mode)&&st.st_uid==0&&!(st.st_mode&0022);
}
static int work_directory(const char *name,uid_t uid,gid_t gid) {
    return !mkdir(name,0700)&&!chown(name,uid,gid);
}
static unsigned number(const char *text) {char *end;unsigned long n=strtoul(text,&end,10);return *text&&!*end&&n>=1000&&n<=65535?(unsigned)n:0;}
/* The engine root handed over by runtime/launch.js: an absolute path under the
 * versioned engine prefix, no "..", no characters outside a fixed set. */
static int valid_engine(const char *engine) {
    size_t n=sizeof(LAMPA_ENGINE_PREFIX)-1;const char *p;
    if(!engine||strncmp(engine,LAMPA_ENGINE_PREFIX,n)||strlen(engine)>=PATH_MAX-32||strstr(engine,".."))return 0;
    for(p=engine;*p;p++)if(!((*p>='a'&&*p<='z')||(*p>='A'&&*p<='Z')||(*p>='0'&&*p<='9')||*p=='/'||*p=='.'||*p=='-'||*p=='_'))return 0;
    return 1;
}
/* server.js must resolve to a root-owned, not group/world-writable regular
 * file inside the tool root (mgu-deploy's versioned layout). */
static int valid_server(void) {
    char real[PATH_MAX];struct stat st;size_t n=sizeof(LAMPA_ROOT "/versions/")-1;
    if(!realpath(LAMPA_SERVER_JS,real)||strncmp(real,LAMPA_ROOT "/versions/",n))return 0;
    return !lstat(real,&st)&&S_ISREG(st.st_mode)&&st.st_uid==0&&!(st.st_mode&0022);
}
int main(int argc,char **argv) {
    if(getuid()!=0||geteuid()!=0){fputs("lampa-backend-launch: root service only\n",stderr);return 125;}
    const int check=argc==2&&!strcmp(argv[1],"--check");
    unsigned uid=LAMPA_UID,app=LAMPA_UID;gid_t audio_gid=0;
    if(!check){if((argc!=5&&argc!=7)||strcmp(argv[1],"--uid")||strcmp(argv[3],"--app-uid"))return 125;uid=number(argv[2]);app=number(argv[4]);if(uid!=LAMPA_UID||app<APP_UID_MIN||app>APP_UID_MAX)return 125;
        if(argc==7){
            struct stat group_file;char *end;
            if(strcmp(argv[5],"--audio-gid")||lstat("/etc/group",&group_file)||!S_ISREG(group_file.st_mode)||group_file.st_uid!=0||(group_file.st_mode&0022))return 125;
            unsigned long requested=strtoul(argv[6],&end,10);if(!*argv[6]||*end||requested==0||requested>65535)return 125;
            struct group *audio_group=getgrnam("mgu_alsa");if(!audio_group||audio_group->gr_gid!=requested)return 125;audio_gid=audio_group->gr_gid;
        }
    }
    /* Copy the only inherited values we accept before the environment is cleared. */
    char engine[PATH_MAX]="";const char *engine_env=getenv("MGU_BROWSER_ENGINE_ROOT");
    if(!check){if(!valid_engine(engine_env))return 125;snprintf(engine,sizeof engine,"%s",engine_env);}
    const char *status_env=getenv("MGU_BROWSER_STATUS_FD");const int status_fd=status_env&&!strcmp(status_env,"3");
    if(!check&&!valid_server()){fputs("lampa-backend-launch: untrusted backend entry point\n",stderr);return 125;}
    const char *resolver=LAMPA_RESOLVER;
    struct stat st;if(lstat(resolver,&st)||!S_ISREG(st.st_mode)||st.st_uid!=0||(st.st_mode&0022))return 125;
    const char *work=LAMPA_WORK;
    if(!root_directory("/var")||!root_directory("/var/opt")||!root_directory(LAMPA_ROOT)||!root_directory(LAMPA_NETWORK_DIR))return 125;
    if(mkdir(work,0755)&&errno!=EEXIST)return 125;
    if(!root_directory(work))return 125;
    if(unshare(CLONE_NEWNS)||mount(NULL,"/",NULL,MS_REC|MS_PRIVATE,NULL)||mount(resolver,"/etc/resolv.conf",NULL,MS_BIND,NULL)){perror("private Lampa resolver");return 125;}
    /* A real aggregate quota, including IndexedDB, caches and temporary files.
     * This mount exists only in the service namespace and vanishes on stop. */
    char options[128];snprintf(options,sizeof options,"size=%lum,nr_inodes=32768,mode=0700,uid=%u,gid=%u",WORK_MIB,uid,app);
    if(mount(LAMPA_WORK_FS,work,"tmpfs",MS_NODEV|MS_NOSUID|MS_NOEXEC,options)||
       !work_directory(LAMPA_WORK_HOME,uid,app)||!work_directory(LAMPA_WORK_TMP,uid,app)||
       !work_directory(LAMPA_WORK_CACHE,uid,app)||!work_directory(LAMPA_WORK_PROFILES,uid,app)){
        perror("bounded Lampa working storage");return 125;
    }
    /* Fixed environment for the backend and, through it, Chromium. */
    char id[24];
    if(clearenv()||setenv("PATH","/usr/bin:/bin",1)||setenv("LANG","C.UTF-8",1)||
       setenv("HOME",LAMPA_WORK_HOME,1)||setenv("TMPDIR",LAMPA_WORK_TMP,1)||setenv("XDG_CACHE_HOME",LAMPA_WORK_CACHE,1))return 125;
    snprintf(id,sizeof id,"%u",uid);if(setenv("MGU_BROWSER_UID",id,1))return 125;
    snprintf(id,sizeof id,"%u",app);if(setenv("MGU_BROWSER_APP_UID",id,1))return 125;
    if(!check&&setenv("MGU_BROWSER_ENGINE_ROOT",engine,1))return 125;
    if(status_fd&&setenv("MGU_BROWSER_STATUS_FD","3",1))return 125;
    if(audio_gid){snprintf(id,sizeof id,"%u",(unsigned)audio_gid);if(setenv("MGU_BROWSER_AUDIO_GID",id,1))return 125;}
    /* The service gid (== uid) stays a supplementary group: the root Wi-Fi broker
     * socket is root:<service gid> 0660, and with car audio the primary gid is
     * mgu_alsa, so without it connect() fails with EACCES. */
    gid_t groups[]={app,uid,audio_gid};gid_t primary=audio_gid?audio_gid:uid;
    // SmartX creates its lock under the writer's primary group. Keep the
    // existing mgu_alsa group, never run the browser or writer as ent_alsa/root.
    if(setgroups(audio_gid?3:2,groups)||setresgid(primary,primary,primary)||setresuid(uid,uid,uid)){perror("backend privilege drop");return 125;}
    if(!setuid(0)||!seteuid(0)){fputs("lampa-backend-launch: privileges could be regained\n",stderr);return 125;}
    struct statvfs capacity;
    if(statvfs(work,&capacity)||capacity.f_blocks*capacity.f_frsize>WORK_MIB*1024UL*1024UL||
       !(capacity.f_flag&ST_NOSUID)||!(capacity.f_flag&ST_NOEXEC)){
        fputs("lampa-backend-launch: working storage exceeds its quota or lacks required mount flags\n",stderr);return 125;
    }
    if(check){printf("{\"uid\":%u,\"gid\":%u,\"workBytes\":%lu,\"noexec\":true,\"nosuid\":true}\n",(unsigned)getuid(),(unsigned)getgid(),capacity.f_blocks*capacity.f_frsize);return 0;}
    for(int fd=status_fd?4:3;fd<1024;fd++)close(fd);
    execl("/usr/bin/node","node",LAMPA_SERVER_JS,(char *)NULL);
    perror("backend exec");return 127;
}
