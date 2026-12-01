# IDE subsite end to end

Tags: ide

The /ide workbench (file tree + editor | preview, terminal drawer) runs a
Vite+React project and a Next.js Pages project end to end.

## Vite and React project runs and live-updates

* I open the subsite page "/ide/"
* The subsite shell shows the panels "file-tree editor preview terminal"
* I pick the IDE template "vite-react"
* The IDE file tree lists "/home/web/src/App.tsx"
* The IDE terminal output contains "npm run dev"
* The IDE preview shows "Hello from React + Vite on bolo!"
* I edit the IDE file "/home/web/src/App.tsx" to render the heading "Edited in the IDE"
* The IDE preview shows "Edited in the IDE"

## Terminal accepts input and reports failures clearly

* I open the subsite page "/ide/"
* I pick the IDE template "vite-react"
* The IDE status bar shows "ready"
* I type "echo bolo-ide-works" in the IDE terminal
* The IDE terminal output contains "bolo-ide-works"
* I type "nosuchcmd" in the IDE terminal
* The IDE terminal output contains "command not found"

## Editor tabs open, switch, close and the preview reloads

* I open the subsite page "/ide/"
* I pick the IDE template "vite-react"
* The IDE tab strip lists "App.tsx"
* The IDE tab strip lists "Preview"
* I open the IDE file "/home/web/package.json"
* The IDE tab strip lists "package.json"
* I close the IDE tab "App.tsx"
* The IDE tab strip does not list "App.tsx"
* I switch to the IDE tab "Preview"
* I reload the IDE preview
* The IDE preview shows "Hello from React + Vite on bolo!"

## Next.js project shows a page and an API route

* I open the subsite page "/ide/"
* I pick the IDE template "next-pages"
* The IDE file tree lists "/home/web/pages/index.tsx"
* The IDE preview shows "Welcome to Next.js on bolo"
* The IDE preview origin returns "bolo Next API" for "/__next/api/hello"
