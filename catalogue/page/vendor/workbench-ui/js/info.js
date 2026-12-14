/* Workbench UI 0.1.0 (f5ca76743072), copied by scripts/update-workbench-ui.mjs: change the kit, not this copy. */
/**
 * The "i" hint (`.wb-info`): the CSS opens it on hover and on keyboard focus. A phone has neither, so
 * a press opens it too, and keeps it open until a second press, Esc or a press elsewhere. Only one is
 * open at a time.
 *
 *   <span class="wb-info">
 *     <button type="button" aria-label="What this shows" aria-describedby="hint-24h">...</button>
 *     <span role="tooltip" id="hint-24h">Sessions by hour against the same hours a week earlier.</span>
 *   </span>
 */

let open = null;

function close() {
	if (!open) return;
	open.setAttribute("aria-expanded", "false");
	open = null;
}

export function wireInfo(root = document) {
	root.querySelectorAll(".wb-info > button").forEach((button) => {
		if (button.dataset.wbWired) return;
		button.dataset.wbWired = "1";
		button.setAttribute("aria-expanded", "false");
		button.addEventListener("click", () => {
			const wasOpen = open === button;
			close();
			if (!wasOpen) {
				button.setAttribute("aria-expanded", "true");
				open = button;
			}
		});
	});

	if (document.documentElement.dataset.wbInfo) return;
	document.documentElement.dataset.wbInfo = "1";
	document.addEventListener("click", (event) => {
		if (open && !(event.target instanceof Element && event.target.closest(".wb-info") === open.parentElement)) close();
	});
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && open) {
			open.focus();
			close();
		}
	});
}
