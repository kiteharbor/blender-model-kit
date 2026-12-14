/* Workbench UI 0.1.0 (f5ca76743072), copied by scripts/update-workbench-ui.mjs: change the kit, not this copy. */
/**
 * Dates and numbers as people say them.
 *
 * - A moment reads "13 Oct 09:12", in the reader's own time zone, with the year only when it is not
 *   this year. A time alone ("09:12") made last week's run read as this morning's.
 * - A day reads "13 Oct", "13 Oct 2025" in another year. ISO dates (2026-10-13) are for machines and
 *   logs.
 * - Logs that mean to match a server log keep UTC to the millisecond, and say so in a tooltip.
 * - A number never wraps away from its unit: join them with a no-break space (formatValue does).
 */

const sameYear = (date) => date.getFullYear() === new Date().getFullYear();

/**
 * The page's language from <html lang>: a Ukrainian page reads "13 жовт. 09:12". English, or no lang,
 * keeps the day before the month ("13 Oct"), as people here say it.
 */
function locale() {
	const lang = (typeof document !== "undefined" && document.documentElement.lang) || "";
	return !lang || /^en(-|$)/i.test(lang) ? "en-GB" : lang;
}

/** "13 Oct 09:12", or "13 Oct 2025 09:12" for another year. */
export function formatMoment(value) {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	const day = date.toLocaleDateString(locale(), { day: "numeric", month: "short", ...(sameYear(date) ? {} : { year: "numeric" }) });
	const time = date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
	return `${day} ${time}`;
}

/** "13 Oct", or "13 Oct 2025" for another year. */
export function formatDay(value) {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleDateString(locale(), { day: "numeric", month: "short", ...(sameYear(date) ? {} : { year: "numeric" }) });
}

/** "12m", "3h", "2d": how long ago, for a line that also gives the moment. */
export function formatAge(value, now = Date.now()) {
	const minutes = Math.max(0, Math.round((now - new Date(value).getTime()) / 60000));
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours}h`;
	return `${Math.round(hours / 24)}d`;
}

/**
 * A share of a whole in whole percent. Near the ends it keeps one decimal, so a share that is not zero
 * never reads "0%" and one that is not all never reads "100%": 6 of 1,596 is "0.4%".
 */
export function formatShare(part, whole) {
	if (!whole) return "-";
	const share = (part / whole) * 100;
	if (share > 0 && share < 0.05) return "<0.1%";
	if ((share > 0 && share < 1) || (share > 99 && share < 100)) return `${share.toFixed(1)}%`;
	return `${Math.round(share)}%`;
}

/** 3751 -> "3,751"; 0.4213 with { percent: true } -> "42%". */
export function formatNumber(value, { percent = false, digits = 0 } = {}) {
	if (value === null || value === undefined || Number.isNaN(Number(value))) return "-";
	return Number(percent ? value * 100 : value).toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: digits }) + (percent ? "%" : "");
}

/** A number and its unit that never part: "1.58 s", "250 ms". */
export function formatValue(value, unit, digits = 0) {
	return `${formatNumber(value, { digits })} ${unit}`;
}

/** <time datetime="..."> with the moment as its text and the full UTC value as its tooltip. */
export function timeElement(value, { day = false } = {}) {
	const date = new Date(value);
	const element = document.createElement("time");
	element.dateTime = date.toISOString();
	element.textContent = day ? formatDay(date) : formatMoment(date);
	element.title = date.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
	return element;
}

/**
 * Turns every `<time data-wb-local datetime="...">` into the reader's local time. A server renders
 * UTC (it does not know the reader's zone); this puts the local moment in, keeping UTC as the tooltip.
 */
export function localizeTimes(root = document) {
	root.querySelectorAll("time[data-wb-local]").forEach((element) => {
		const value = element.getAttribute("datetime");
		if (!value) return;
		const day = element.getAttribute("data-wb-local") === "day";
		element.textContent = day ? formatDay(value) : formatMoment(value);
		element.title = new Date(value).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
	});
}
