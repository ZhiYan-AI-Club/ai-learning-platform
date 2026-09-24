/**
 * 平台 UI 插件 · 宿主半（node half）
 * 这一半什么都不做，只给 Loader 一个「行」；
 * 浏览器那一半由 exports["./client"] 提供，dsh 会自动把它变成 /plugins/platform-ui/client.js。
 */
function apply() {}
export { apply };
