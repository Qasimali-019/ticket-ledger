const api = { get: () => Promise.resolve({ data: { success: true, data: {} } }), post: () => new Promise(() => {}), interceptors: { request: { use() {} }, response: { use() {} } }, defaults: { headers: { common: {} } } };
export const getClientSessionId = () => 'harness';
export const trackClientBehavior = async () => {};
export default api;
