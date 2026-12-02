# Vite npm browser modules

Verifies the framework adapter's local npm-module lane independently of the
catalog UI: an installed non-React package is rewritten to the adapter's npm
endpoint, bundled as browser ESM, and executed by Chrome.

## Bundle an installed npm package for browser import

* I boot a container
* I install packages "is-odd"
* I write file "/src/main.ts" with content "import isOdd from 'is-odd'; console.log(isOdd(3));"
* The vite server bundles "is-odd" for the browser
