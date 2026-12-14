/* Workbench UI 0.1.0 (f5ca76743072), copied by scripts/update-workbench-ui.mjs: change the kit, not this copy. */
/**
 * Theme: "dark" or "light", set as `data-theme` on <html>.
 *
 * The reader's choice is kept in localStorage. With nothing stored, the page follows the system. The
 * tokens use `light-dark()`, so a page without JavaScript follows the system too.
 *
 * Put THEME_BOOT_SCRIPT inline in <head>, before the stylesheet, so the first paint already has the
 * right theme. Loaded later, a dark page flashes white.
 */

export const THEME_KEY = "wb.theme";

/** Inline this in <head>. It must not wait for a module or for the DOM. */
export const THEME_BOOT_SCRIPT = `(function(){var t;try{t=localStorage.getItem('${THEME_KEY}')}catch(e){}if(t!=='dark'&&t!=='light'){t=window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.setAttribute('data-theme',t)})();`;

export function currentTheme() {
	const set = document.documentElement.getAttribute("data-theme");
	if (set === "dark" || set === "light") return set;
	return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function setTheme(theme) {
	document.documentElement.setAttribute("data-theme", theme);
	try {
		window.localStorage.setItem(THEME_KEY, theme);
	} catch {
		/* storage off: the choice lasts until the page closes */
	}
	document.dispatchEvent(new CustomEvent("wb:theme", { detail: { theme } }));
}

/**
 * Wires every `[data-wb-theme-toggle]` button: a switch that shows the theme in use and flips it.
 * The markup is in docs/components.md (Theme toggle).
 */
export function wireThemeToggles(root = document) {
	const toggles = root.querySelectorAll("[data-wb-theme-toggle]");
	const render = () => {
		const dark = currentTheme() === "dark";
		toggles.forEach((button) => button.setAttribute("aria-checked", String(dark)));
	};
	toggles.forEach((button) => {
		if (button.dataset.wbWired) return;
		button.dataset.wbWired = "1";
		button.addEventListener("click", () => {
			setTheme(currentTheme() === "dark" ? "light" : "dark");
			render();
		});
	});
	render();
}
