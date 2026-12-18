const ua = navigator.userAgent;
// An iPad asks for desktop sites as a Mac, but it has a touch screen.
const os = /Android|iPhone|iPad/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1) ? undefined : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : undefined;
if (os) for (const el of document.querySelectorAll("[data-download]")) el.textContent = `Download for ${os}`;
if (os) document.querySelector(`[data-os="${os}"]`)?.toggleAttribute("data-yours", true);
export {};
