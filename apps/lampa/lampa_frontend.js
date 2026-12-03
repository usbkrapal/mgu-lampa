'use strict';
// Lampa app frontend (ARCHITECTURE §3.1). The order matters: the native image bridge
// patches the kit's renderer client and Display before ./kit/mgu is loaded.
// Everything else (modes, draw loop, input, overlays, Wi-Fi, settings, drive gate, audio)
// is in lampa_app.js (src/frontend), so it can be tested without the kit.
const nativeBridge = require('./native_image_bridge');
nativeBridge.install();
const mgu = require('./kit/mgu');
const { setImage } = require('./kit/record');
const installLayout = require('./browser_layout');
const shutdown = require('./browser_shutdown');
const LampaApp = require('./lampa_app');

mgu.run({
    async start(ctx) {
        installLayout(ctx.display);
        // Full width and height: the logical page is 1600 x 600 (the whole 1920 x 720 glass).
        if (ctx.display && ctx.display.browserSetFullscreen) ctx.display.browserSetFullscreen(true);
        const app = LampaApp.start(ctx, {
            setImage: setImage,
            markDirty: nativeBridge.markDirty,
            setControllerHandler: nativeBridge.setControllerHandler,
            shutdown: shutdown
        });
        process.once('exit', () => app.destroy());
    }
});
