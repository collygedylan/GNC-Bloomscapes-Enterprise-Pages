/** @param {string} operation Registered Marketing Inquiry command. @param {object} params Farm-scoped request.
 * @returns {Promise<object|object[]>} Directory or exact queue receipt. */
async function requestBloomMarketingInquiry(operation,params) {
    const {client,owner} = await requireBloomscapesSession();
    if (borrowedHelpPreview() || params.p_farm!==getBloomscapesFarm()) throw new Error('Marketing Inquiry access changed.');
    const response = bloomscapesData(await client.rpc(operation,params));
    await requireBloomscapesOwner(owner);
    if (borrowedHelpPreview() || params.p_farm!==getBloomscapesFarm()) throw new Error('Marketing Inquiry access changed.');
    return response;
}
