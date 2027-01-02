const KEY = "evmcrispr:transactionDetails";

/** Whether runs say what each transaction does. Of this browser, for every
 *  script; off until it is switched on. */
export function readDetailsSetting(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

export function persistDetailsSetting(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(KEY, "on");
    else window.localStorage.removeItem(KEY);
  } catch {
    // It lasts as long as the page.
  }
}
