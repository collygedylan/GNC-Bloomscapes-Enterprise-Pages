(function (root) {
    const bloomscapesProjectRef = 'ozuligoikpyzgnmeccrw';
    const publicHosts = new Set(['bloomscapes.app', 'www.bloomscapes.app']);
    const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
    const isPublicHostname = hostname => publicHosts.has(String(hostname).toLowerCase());
    const isAllowedAppHostname = (hostname = root.location.hostname, protocol = root.location.protocol) => {
        const host = String(hostname).toLowerCase();
        const hosted = isPublicHostname(host) || host === 'collygedylan.github.io';
        return protocol === 'https:' && hosted || ['http:', 'https:'].includes(protocol) && localHosts.has(host);
    };
    const allowedOrigin = isAllowedAppHostname();
    Object.defineProperty(root, 'isAllowedAppHostname', {value: isAllowedAppHostname});
    Object.defineProperty(root, 'GncBloomscapesEnvironment', {
        value: Object.freeze({
            enabled: allowedOrigin,
            isPublicHostname,
            projectRef: bloomscapesProjectRef,
            supabaseHostname: allowedOrigin ? bloomscapesProjectRef + '.supabase.co' : '',
            supabaseUrl: allowedOrigin ? 'https://' + bloomscapesProjectRef + '.supabase.co' : root.location.origin,
            publishableKey: 'sb_publishable_RLKtJFn5X7YlCaFS3RbUqw_dcrgDrwt',
            authStorageKey: 'sb-' + bloomscapesProjectRef + '-auth-token'
        })
    });
})(globalThis);

window.guardRememberedSessionBeforePaint = function () {
    if (window.hasAgDataRememberedSession()) {
        window.__agdataDisarmBootGuards();
        document.documentElement.classList.add('agdata-retained-prepaint', 'agdata-authenticated-boot');
    }
};
