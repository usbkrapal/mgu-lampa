'use strict';
// BrowserSession mixin (ARCHITECTURE §4.5). browser_session.js merges it into
// the prototype; browser_pages.js calls installLampa() for every tab session
// and BrowserSession.event() offers every CDP event to lampaEvent() first.
//
//   installLampa(session, pipe)  binding + new-document bootstrap + evaluate now
//   lampaEvent(event) -> bool     consumes Runtime.bindingCalled for our binding;
//                                 valid hints are emitted as 'lampa' {type, ...}
//                                 only when the call comes from the default
//                                 execution context of the selected tab's main
//                                 frame while that frame shows a Lampa site
//                                 (Runtime.addBinding is visible to every frame
//                                 and survives navigation to other sites).
//   lampaLocale(locale)           seeds Lampa's language for later documents
//   lampaConfigure(overrides)     see lampa_bootstrap.config()
const Bootstrap = require('./lampa_bootstrap'), Bridge = require('./lampa_bridge'), Local = require('./lampa_identity');
const URLClass = require('url').URL;

const MAX_CONTEXTS = 256;
function originOf(value) {
    try { const u = new URLClass(String(value)); return /^https?:$/.test(u.protocol) && !u.username && !u.password ? { origin: u.origin, path: u.pathname } : null; } catch (e) { return null; }
}
// Same rule as server.js lampaURL(): exact origin and a path inside the site's base path.
function onLampaSite(url, sites) {
    const u = originOf(url);
    return !!u && sites.some(s => u.origin === s.origin && (u.path.indexOf(s.path) === 0 || u.path + '/' === s.path));
}

const IGNORABLE = /Cannot find default execution context|Execution context was destroyed|Cannot find context with specified id/;

module.exports = {
    lampaConfigure(overrides) {
        this.lampaOverrides = Object.assign({}, this.lampaOverrides || {}, overrides || {});
        this.lampaConfig = Bootstrap.config(this.lampaOverrides);
        this.lampaSourceText = null;
        return this.lampaConfig;
    },
    lampaLocale(locale) {
        if (typeof locale !== 'string' || !/^[a-zA-Z]{2,3}([-_][a-zA-Z0-9]{2,8})*$/.test(locale)) throw new Error('Invalid locale');
        const cfg = this.lampaConfigure({ locale: locale });
        return { language: cfg.defaults.language };
    },
    lampaSource() {
        if (!this.lampaSourceText) this.lampaSourceText = Bootstrap.build(this.lampaConfig || Bootstrap.DEFAULT_CFG);
        return this.lampaSourceText;
    },
    async installLampa(session, pipe) {
        pipe = pipe || this.pipe;
        const source = this.lampaSource();
        await pipe.send('Runtime.addBinding', { name: Bridge.BINDING }, session);
        await pipe.send('Page.addScriptToEvaluateOnNewDocument', { source: source }, session);
        // Same pattern as installVideoFit: also cover a document that is
        // already loaded (the bootstrap ignores about:blank and other hosts).
        await pipe.send('Runtime.evaluate', { expression: source }, session).catch(error => { if (!IGNORABLE.test(error && error.message || '')) throw error; });
    },
    // Tracks default execution contexts per session ({frameId, origin}); never consumes these events.
    lampaTrack(event) {
        const p = event.params || {}, session = event.sessionId || '';
        const contexts = this.lampaContexts || (this.lampaContexts = new Map());
        const key = id => session + ':' + id;
        if (event.method === 'Runtime.executionContextCreated') {
            const c = p.context, aux = c && c.auxData;
            if (c && aux && aux.isDefault === true && typeof aux.frameId === 'string' && (contexts.size < MAX_CONTEXTS || contexts.has(key(c.id))))
                contexts.set(key(c.id), { session: session, frameId: aux.frameId, origin: String(c.origin || '') });
        } else if (event.method === 'Runtime.executionContextDestroyed') {
            contexts.delete(key(p.executionContextId));
        } else if (event.method === 'Runtime.executionContextsCleared' || event.method === 'Target.detachedFromTarget') {
            const gone = event.method === 'Target.detachedFromTarget' ? p.sessionId : session;
            for (const [k, c] of contexts) if (c.session === gone) contexts.delete(k);
        }
        // No reset on Page.frameNavigated: the main frame keeps its id across
        // navigations and the new document's context may be reported first;
        // executionContextsCleared plus the origin check at call time cover it.
    },
    // The caller is the Lampa page itself: the selected tab's main frame, its
    // default world, on an allowed Lampa site.
    lampaCaller(event) {
        const session = event.sessionId, contexts = this.lampaContexts;
        const c = contexts && contexts.get(session + ':' + event.params.executionContextId);
        const tab = (this.tabs || []).find(t => t.session === session);
        if (!c || !tab || !tab.mainFrame || c.frameId !== tab.mainFrame) return false;
        const sites = this.lampaSites || Local.sites(), page = originOf(tab.url);
        return !!page && page.origin === c.origin && onLampaSite(tab.url, sites);
    },
    lampaEvent(event) {
        if (!event || !event.method) return false;
        if (event.method !== 'Runtime.bindingCalled') { this.lampaTrack(event); return false; }
        if (!event.params || event.params.name !== Bridge.BINDING) return false;
        // Only the selected tab's top-level session speaks for Lampa.
        if (!event.sessionId || event.sessionId !== this.session) return true;
        if (!this.lampaCaller(event)) return true;
        const message = Bridge.parse(event.params.payload);
        if (message) this.emit('lampa', message);
        return true;
    }
};
