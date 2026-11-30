import { copy } from "./copy.mjs";
import { renderPage } from "./view.mjs";

export const landingPolicy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'",
  "connect-src 'none'", "form-action 'none'", "base-uri 'none'",
].join("; ");

/** @param {import("./view.mjs").Locale} locale @param {boolean} checkoutAvailable */
export function renderLanding(locale, checkoutAvailable) {
  return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${landingPolicy}">
  <meta name="referrer" content="no-referrer">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${copy[locale].title} | unstandard</title>
  <link rel="stylesheet" href="./styles.css">
  <script type="module" src="./client.mjs"></script>
</head>
<body>
  <div id="b2c"${checkoutAvailable ? ' data-checkout="available"' : ""}>${renderPage(locale, {}, null, false, checkoutAvailable)}</div>
</body>
</html>`;
}
