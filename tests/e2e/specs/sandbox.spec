# Sandbox Subsite

Terminal-first Node playground in the justbash.dev style: editor and terminal
side by side, with a chip row of example commands. The spec drives the real UI
(chips, xterm input) and asserts every flow is observable in the terminal.

## A script runs from the chip row

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I click the example chip "Run index.js"
* The terminal output contains "Hello from the bolo sandbox"
* I run "node -e \"console.log('quoted-ok')\"" in the terminal
* The terminal output contains "quoted-ok"

## Editing the editor and pressing Run executes the new code

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I replace the editor content with "console.log(\"edited in the sandbox editor\")"
* I click the sandbox editor run button
* The terminal output contains "edited in the sandbox editor"

## Terminal input supports readline editing and history

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I run "node index.js" in the terminal
* The terminal output contains "Hello from the bolo sandbox"
* I run "clear" in the terminal
* I recall terminal history entry "2"
* The visible terminal contains "node index.js"
* I clear the terminal input
* The visible terminal does not contain "node index.js"

## Bare node starts a REPL with multiline continuation

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I run "node" in the terminal
* The terminal output contains "Welcome to Node.js REPL"
* I click the example chip "REPL: open a function"
* The terminal output contains "..."
* I run "return n * 2" in the terminal
* I run "}" in the terminal
* I run "twice(21)" in the terminal
* The terminal output contains "42"

## npm install works in the sandbox

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I click the example chip "Install chalk"
* The terminal output contains "exit 0"
* I click the example chip "Try chalk"
* The terminal output contains "chalk says"

## The HTTP server chip starts a reachable server

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I click the example chip "Start HTTP server"
* The terminal output contains "sandbox server listening on 3000"
* A preview is shown for the sandbox server
