/* Workbench UI 0.1.0 (f5ca76743072), copied by scripts/update-workbench-ui.mjs: change the kit, not this copy. */
/**
 * Toasts: short notices in the bottom right corner that go by themselves.
 *
 * Use one for the outcome of an action the reader just took ("Link copied", "Nothing was probed: a run
 * started a short time ago"). Never put the only copy of important information, or a control, in a
 * toast: it disappears. The container is a manual popover, so it shows over an open modal dialog too.
 */

const TIMEOUT = { ok: 3500, info: 3500, warn: 6000, error: 6000 };

function container() {
	let box = document.getElementById("wb-toasts");
	if (!box) {
		box = document.createElement("div");
		box.id = "wb-toasts";
		box.className = "wb-toasts";
		box.setAttribute("role", "status");
		box.setAttribute("aria-live", "polite");
		box.setAttribute("popover", "manual");
		document.body.appendChild(box);
	}
	return box;
}

/**
 * @param {string} message one or two plain sentences
 * @param {{ kind?: "ok" | "info" | "warn" | "error", timeout?: number }} [options]
 * @returns {HTMLElement} the toast, already shown
 */
export function showToast(message, options = {}) {
	const kind = options.kind || "info";
	const box = container();
	// Hide and show again, so the container goes on top of a dialog opened after it.
	if (box.matches(":popover-open")) box.hidePopover();
	box.showPopover();

	const toast = document.createElement("div");
	toast.className = "wb-toast";
	toast.dataset.kind = kind;
	toast.textContent = message;
	box.appendChild(toast);

	window.setTimeout(() => {
		toast.remove();
		if (!box.children.length && box.matches(":popover-open")) box.hidePopover();
	}, options.timeout ?? TIMEOUT[kind] ?? 3500);
	return toast;
}
