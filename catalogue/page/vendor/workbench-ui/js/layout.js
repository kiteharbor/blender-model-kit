/* Workbench UI 0.1.0 (f5ca76743072), copied by scripts/update-workbench-ui.mjs: change the kit, not this copy. */
/**
 * The workbench app shell (`.wb-app`): side panels that open and close, and tile columns a reader can
 * pick. The choices live on <html> as data attributes, so CSS lays the page out, and in localStorage,
 * so the page opens the way it was left.
 *
 *   <button class="wb-btn wb-btn--icon" data-wb-panel-toggle="left" aria-pressed="true"
 *           aria-label="Settings panel" title="Settings panel (Ctrl+B)">...</button>
 *   <html data-left="on|off" data-right="on|off" data-columns="1|2|3">
 *
 * Nothing is stored on a narrow window: there a panel opens over the content for a moment, and what a
 * reader did on a phone should not decide how the desktop opens.
 */

const KEY = "wb.layout";
const NARROW = "(max-width: 899px)";

function load() {
	try {
		return JSON.parse(localStorage.getItem(KEY) || "{}") || {};
	} catch {
		return {};
	}
}

function save(state) {
	if (window.matchMedia(NARROW).matches) return;
	try {
		localStorage.setItem(KEY, JSON.stringify(state));
	} catch {
		/* storage off */
	}
}

export function wireLayout() {
	const root = document.documentElement;
	const state = { left: "on", right: "on", columns: "", ...load() };
	if (window.matchMedia(NARROW).matches) {
		state.left = "off";
		state.right = "off";
	}
	const apply = () => {
		root.dataset.left = state.left;
		root.dataset.right = state.right;
		if (state.columns) root.dataset.columns = state.columns;
		else delete root.dataset.columns;
		document.querySelectorAll("[data-wb-panel-toggle]").forEach((button) => {
			button.setAttribute("aria-pressed", String(state[button.getAttribute("data-wb-panel-toggle")] === "on"));
		});
		document.querySelectorAll("[data-wb-columns]").forEach((button) => {
			button.setAttribute("aria-pressed", String(button.getAttribute("data-wb-columns") === (state.columns || "auto")));
		});
	};
	const flip = (side) => {
		state[side] = state[side] === "on" ? "off" : "on";
		save(state);
		apply();
	};

	document.querySelectorAll("[data-wb-panel-toggle]").forEach((button) => {
		if (button.dataset.wbWired) return;
		button.dataset.wbWired = "1";
		button.addEventListener("click", () => flip(button.getAttribute("data-wb-panel-toggle")));
	});
	document.querySelectorAll("[data-wb-columns]").forEach((button) => {
		if (button.dataset.wbWired) return;
		button.dataset.wbWired = "1";
		button.addEventListener("click", () => {
			const value = button.getAttribute("data-wb-columns");
			state.columns = value === "auto" ? "" : value;
			save(state);
			apply();
		});
	});
	if (!root.dataset.wbLayoutKeys) {
		root.dataset.wbLayoutKeys = "1";
		document.addEventListener("keydown", (event) => {
			// Ctrl+B for the left panel and Ctrl+Alt+B for the right, as in code editors.
			if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "b") return;
			const side = event.altKey ? "right" : "left";
			if (!document.querySelector(`[data-wb-panel-toggle="${side}"]`)) return;
			event.preventDefault();
			flip(side);
		});
	}
	apply();
}

/**
 * Wall screen: a board cast to a TV and read from across a room (`<html data-wall>`, styled in
 * card.css). `?wall=1` turns it on, so a link opens the wall the way it was set up; a
 * `[data-wb-wall-toggle]` button switches it, keeps the address in step and is the way out, so it
 * never hides. Esc leaves it too.
 *
 *   <button class="wb-btn" data-tint="blue" data-wb-wall-toggle aria-pressed="false">
 *     <span data-wb-wall-label="off">Wall screen</span><span data-wb-wall-label="on">Exit wall screen</span>
 *   </button>
 */
export function wireWall(root = document) {
	const html = document.documentElement;
	if (new URLSearchParams(location.search).get("wall") === "1") html.setAttribute("data-wall", "");
	const sync = () => {
		document.querySelectorAll("[data-wb-wall-toggle]").forEach((button) => button.setAttribute("aria-pressed", String(html.hasAttribute("data-wall"))));
	};
	const set = (on) => {
		html.toggleAttribute("data-wall", on);
		const url = new URL(location.href);
		if (on) url.searchParams.set("wall", "1");
		else url.searchParams.delete("wall");
		history.replaceState(history.state, "", url);
		sync();
	};
	root.querySelectorAll("[data-wb-wall-toggle]").forEach((button) => {
		if (button.dataset.wbWired) return;
		button.dataset.wbWired = "1";
		button.addEventListener("click", () => set(!html.hasAttribute("data-wall")));
	});
	if (!html.dataset.wbWallKeys) {
		html.dataset.wbWallKeys = "1";
		document.addEventListener("keydown", (event) => {
			if (event.key === "Escape" && html.hasAttribute("data-wall") && !document.querySelector("dialog[open]")) set(false);
		});
	}
	sync();
}
