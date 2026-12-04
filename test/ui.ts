// The page's controls as the e2e tests drive them. The page is React + Kumo (src/ui): a Kumo Select is a trigger with its options in a
// popup (Base UI, not a native <select>), Kumo Tabs are role="tab" with aria-selected, and the text boxes are React's (a value set from
// outside goes through the element's value setter and an input event, as typing does).
import type { Page } from "puppeteer-core";

const LANGS = { Python: "python", JavaScript: "javascript", "C++": "cpp" };

/** Picks the option with `value` in the Select whose trigger has the id (examples, vz-lang); focus then leaves it, as page.select did. */
export async function pick(page: Page, id: string, value: string) {
  await page.click(`#${id}`);
  const option = `.vz-option-${value}`;
  await page.waitForSelector(option, { visible: true });
  await page.click(option);
  await page.waitForSelector(option, { hidden: true });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}
/** The text of the Select's current option (or its placeholder). */
export const picked = (page: Page, id: string) => page.$eval(`#${id}`, (e) => e.textContent.trim());
/** The language picked: python, javascript or cpp. */
export const lang = async (page: Page) => LANGS[await picked(page, "vz-lang")];
/** Sets a text box's value the way typing does (React sees it). */
export const fill = (page: Page, sel: string, value: string) =>
  page.$eval(
    sel,
    (e, v) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(e, v);
      e.dispatchEvent(new Event("input", { bubbles: true }));
    },
    value,
  );
