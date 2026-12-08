const hashOf = (hash) => {
  const h = String(hash ?? "").replace(/^#/, "");
  return h ? `#${h}` : "";
};
async function openPage(path, hash) {
  const [file, inline = ""] = String(path).split(/#(.*)/s);
  const url = chrome.runtime.getURL(file) + hashOf(hash ?? inline);
  await chrome.tabs.create({ url, active: true });
}
const openOptions = (hash) => openPage("options.html", hash);
const openConsole = (hash) => openPage("console.html", hash);
export {
  openConsole,
  openOptions,
  openPage
};
