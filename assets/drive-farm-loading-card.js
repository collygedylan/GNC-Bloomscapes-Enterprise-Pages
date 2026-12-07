/** @returns {void} Paints the empty Drive surface while its selected farm is hydrating. */
function showDriveFarmLoadingCard() {
    const container = document.getElementById('drive-content');
    const crumb = document.getElementById('drive-crumb');
    const farm = getBloomscapesFarm();
    if (!container || !crumb) return;
    applyDriveRenderMarkup(container,crumb,'Drive Mode',`<div class="p-8 text-center text-gray-400" role="status">Loading ${esc(farm)} inventory...</div>`,
        'drive:farm-loading:'+farm);
}
