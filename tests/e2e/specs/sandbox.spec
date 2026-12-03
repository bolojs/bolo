# Sandbox Subsite

Terminal-first Node playground: an example picker, editor and terminal side
by side. Picking an example loads its code into the editor and runs its
command in the terminal, so the editor always shows what is running.

## The default example runs TypeScript in the tab

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* The terminal output contains "hello, from TypeScript"
* The terminal output does not contain "exit "

## Picking an example loads its code and runs it

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I pick the sandbox example "HTTP server"
* The editor contains "sandbox server listening"
* The terminal output contains "sandbox server listening on 3000"
* A preview is shown for the sandbox server

## An npm example installs and runs

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I pick the sandbox example "Install a package"
* The terminal output contains "chalk says"
* The terminal output does not contain "exit "

## Worker threads run in the sandbox

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I pick the sandbox example "Worker threads"
* The terminal output contains "from worker:"

## Editing the editor and pressing Run executes the new code

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I replace the editor content with "console.log(\"edited in the sandbox editor\")"
* I click the sandbox editor run button
* The terminal output contains "edited in the sandbox editor"

## Terminal input supports readline editing and history

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* I run "node index.ts" in the terminal
* The terminal output contains "hello, from TypeScript"
* I run "clear" in the terminal
* I recall terminal history entry "2"
* The visible terminal contains "node index.ts"
* I clear the terminal input
* The visible terminal does not contain "node index.ts"

## Bare node starts a REPL with multiline continuation

* I open the subsite page "/sandbox/"
* The subsite runtime is ready
* The terminal output contains "hello, from TypeScript"
* I run "node" in the terminal
* The terminal output contains "Welcome to Node.js REPL"
* I run "const twice = (n) => {" in the terminal
* The terminal output contains "..."
* I run "return n * 2" in the terminal
* I run "}" in the terminal
* I run "twice(21)" in the terminal
* The terminal output contains "42"
