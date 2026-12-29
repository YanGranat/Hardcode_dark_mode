# Hardcode Dark Mode

A Chrome extension for building a dark theme on each site: invert the whole page with exclusions, or invert only selected blocks.

![Choose what turns dark and preserve original colors inside selected blocks](docs/illustrations/hero.png)

<img src="docs/screenshots/popup.png" alt="The popup showing a saved newsletter rule and separate theme switches for two sites" width="320">

More screenshots: [whole-page mode](docs/screenshots/whole-page.png) · [selected blocks](docs/screenshots/selected-blocks.png).

## Install

Requires Chrome 119 or newer. [Install from Chrome Web Store](https://chromewebstore.google.com/detail/afeomckkfillfkdjpigokjmoomigcdfb).

For manual installation, download and extract the extension ZIP from the [latest release](https://github.com/YanGranat/Hardcode_dark_mode/releases/latest). Open `chrome://extensions/`, enable **Developer mode**, click **Load unpacked**, and select the extracted folder. You can also load this source folder directly; no build step is needed.

After source changes, reload the extension and refresh already open themed tabs.

## Use

Open the extension on a website and click **Add site**. The theme applies only to sites in your library and any subdomains you choose to include.

- **Whole page** inverts the page. Click **Adjust element**, then select a block to keep its colors. For an image, choose **Keep colors** or **Invert with page**. Manage saved choices under **Page rules**.
- **Selected blocks** leaves the page unchanged until you **Configure block**. Add exceptions inside the block to preserve their original rendered colors without reversing the inversion.

![Add a site, exclude the newsletter bar, and review the saved rule in the popup](docs/screenshots/demo.gif)

Click an element to preview it. **Larger** and **Smaller** adjust the selection. Choose **Similar elements** to include matching current and future elements; check the outlines and match count before saving.

**Save** commits the block and its exceptions together. **Back** or Escape during exception selection discards that exception; closing the editor discards the entire draft. Click a saved block in the popup to edit it again.

Each rule has its own pause switch. **Rule settings** lets you name it and **Show matches on page** highlights its current matches. A block's nested exceptions have the same controls.

Use **Site settings** to adjust brightness and contrast, skip pages with their own dark theme, or include subdomains. Entries match one protocol and hostname across paths and ports. To give a subdomain its own settings, open it and click **Customize**. Its settings take priority, even when you turn its theme off.

Toggle the current saved site with **Alt+Shift+D** (customize it at `chrome://extensions/shortcuts`) or use the popup. Switching modes retains both rule sets. You can restore the last removed site during the same browser session.

The popup provides library sorting and settings export/import. Export before moving an unpacked extension: Chrome gives a moved folder new storage. Import is also available on the extension's **Options** page.

## Privacy

HTTP/HTTPS access is requested once. Theme scripts are registered only for enabled library sites with granted access. Withholding access in Chrome suspends the theme without deleting its settings.

Site rules stay in local storage; language and sorting use Chrome sync storage. There is no analytics, remote code, external asset loading, or extension-initiated network traffic.

See the [privacy policy](PRIVACY.md) for details.

## Development

Requires Node.js 22 or newer:

```sh
node scripts/check-all.mjs
```

This runs static checks and unit tests. GitHub Actions also runs four headless browser suites with Playwright 1.63.0. To run every browser suite locally, set `HDM_PLAYWRIGHT_PATH` to an installed `playwright-core/index.mjs` and `HDM_CHROMIUM` to its full Chromium executable, then run `node scripts/check-all.mjs --browser`. Without Playwright configured, browser checks are skipped. Suites use isolated profiles. Set `HDM_HEADLESS=1` to run supported suites headlessly; native popup checks still open an isolated browser window.

## License

[MIT](LICENSE)
