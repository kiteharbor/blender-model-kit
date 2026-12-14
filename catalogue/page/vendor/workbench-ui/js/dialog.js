/* Workbench UI 0.1.0 (f5ca76743072), copied by scripts/update-workbench-ui.mjs: change the kit, not this copy. */
/**
 * Dialogs: native <dialog> opened with showModal(), in three parts (head, body, foot).
 *
 * - The head has the title and a close (×). Esc closes too, as the browser does for a modal dialog.
 * - The foot has the actions on the right and, on the left, the reason a press did nothing
 *   (`.wb-dialog__reason`). A press that only turned fields red left the reader guessing.
 * - Focus returns to the control that opened the dialog when it closes (native behaviour).
 * - A press on the backdrop closes it, when the press started there too: a drag that selects text
 *   inside and ends outside is not meant as a press on the backdrop.
 */

/** Wires `[data-wb-open="dialogId"]` triggers and every `.wb-dialog` in `root`. */
export function wireDialogs(root = document) {
	root.querySelectorAll("[data-wb-open]").forEach((trigger) => {
		if (trigger.dataset.wbWired) return;
		trigger.dataset.wbWired = "1";
		trigger.addEventListener("click", () => {
			const dialog = document.getElementById(trigger.getAttribute("data-wb-open"));
			if (dialog && !dialog.open) {
				setReason(dialog, "");
				dialog.showModal();
			}
		});
	});
	root.querySelectorAll(".wb-dialog").forEach(wireDialog);
}

/** Closes one dialog on its `[data-wb-close]` controls (the value becomes `returnValue`) and on its backdrop. */
export function wireDialog(dialog) {
	if (dialog.dataset.wbWired) return;
	dialog.dataset.wbWired = "1";
	let pressedOutside = false;
	dialog.addEventListener("pointerdown", (event) => {
		pressedOutside = event.target === dialog && outside(dialog, event);
	});
	dialog.addEventListener("click", (event) => {
		if (event.target === dialog && pressedOutside && outside(dialog, event)) {
			dialog.close("backdrop");
			return;
		}
		const close = event.target instanceof Element ? event.target.closest("[data-wb-close]") : null;
		if (close && dialog.contains(close)) dialog.close(close.getAttribute("data-wb-close") || "close");
	});
}

function outside(dialog, event) {
	const box = dialog.getBoundingClientRect();
	return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
}

/** Says, in the foot, why the last press did nothing. An empty message hides the line. */
export function setReason(dialog, message) {
	const line = dialog.querySelector(".wb-dialog__reason");
	if (!line) return;
	line.textContent = message;
	line.hidden = !message;
}

/**
 * A dialog built on the fly, for a question that needs an answer before going on.
 * Resolves true for the confirm button, false for Cancel, the close or Esc.
 *
 * The words default to English; a page in another language passes its own, the close's name too.
 *
 * @param {{ title: string, body: string, confirm?: string, cancel?: string, close?: string, danger?: boolean }} options
 * @returns {Promise<boolean>}
 */
export function confirmDialog({ title, body, confirm = "Confirm", cancel = "Cancel", close = "Close", danger = false }) {
	const dialog = buildDialog(title, { close });
	const text = document.createElement("p");
	text.textContent = body;
	dialog.querySelector(".wb-dialog__body").appendChild(text);
	const foot = dialog.querySelector(".wb-dialog__foot");
	foot.appendChild(button(cancel, "wb-btn", "cancel"));
	foot.appendChild(button(confirm, danger ? "wb-btn wb-btn--danger-solid" : "wb-btn wb-btn--primary", "confirm"));
	return new Promise((resolve) => {
		dialog.addEventListener("close", () => {
			resolve(dialog.returnValue === "confirm");
			dialog.remove();
		});
		document.body.appendChild(dialog);
		wireDialog(dialog);
		dialog.showModal();
	});
}

/**
 * A dialog with the head and an empty body and foot, not yet in the page. `close` names the close
 * button for screen readers, in the page's language.
 */
export function buildDialog(title, { close = "Close" } = {}) {
	const dialog = document.createElement("dialog");
	dialog.className = "wb-dialog";
	const id = `wb-dialog-${Math.random().toString(36).slice(2, 8)}`;
	dialog.setAttribute("aria-labelledby", `${id}-title`);
	dialog.innerHTML = `
		<div class="wb-dialog__head">
			<h2 id="${id}-title"></h2>
			<button type="button" class="wb-close" data-wb-close>${CLOSE_ICON}</button>
		</div>
		<div class="wb-dialog__body"></div>
		<div class="wb-dialog__foot"><p class="wb-dialog__reason" role="alert" hidden></p></div>`;
	dialog.querySelector("h2").textContent = title;
	const closeButton = dialog.querySelector(".wb-close");
	closeButton.setAttribute("aria-label", close);
	closeButton.title = close;
	return dialog;
}

/** A foot button; its label sits in a span, so it is centred by its capitals like every button. */
function button(label, className, value) {
	const element = document.createElement("button");
	element.type = "button";
	element.className = className;
	const span = document.createElement("span");
	span.textContent = label;
	element.appendChild(span);
	element.setAttribute("data-wb-close", value);
	return element;
}

const CLOSE_ICON =
	'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
