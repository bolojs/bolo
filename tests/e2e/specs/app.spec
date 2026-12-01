# Full-stack app subsite

The /app subsite runs a backend (route files in the container VFS) and a
request builder in one tab. Editing a route applies live through the service
worker with no restart.

## Edit a route and see the new response

* I open the subsite page "/app/"
* The subsite service worker at "/app/sw.js" controls the page
* The subsite runtime is ready
* I reset the backend routes to the starters
* I select the backend route file "hello.js"
* I send the request
* The response status is "200"
* The response body contains "hello from the bolo backend"
* I open the backend handler for the selected request
* I change the hello handler message to "edited live, no restart"
* I activate the "hello" tab
* I send the request
* The response body contains "edited live, no restart"
* No service worker errors were recorded

## A POST request sends a JSON body

* I open the subsite page "/app/"
* The subsite runtime is ready
* I reset the backend routes to the starters
* I select the backend route file "create-item.js"
* I open the request body section
* I choose the JSON body type
* I enter the request body "{\"name\":\"E2E item\"}"
* I send the request
* The response status is "201"
* The response body contains "E2E item"
* No service worker errors were recorded

## The backend workspace terminal runs quoted Node commands

* I open the subsite page "/app/"
* The subsite runtime is ready
* I run "node -e \"console.log('app-terminal-ok')\"" in the terminal
* The terminal output contains "app-terminal-ok"
* No service worker errors were recorded

## Custom headers reach the backend handler

* I open the subsite page "/app/"
* The subsite runtime is ready
* I reset the backend routes to the starters
* I select the backend route file "echo.js"
* I open the request headers section
* I set request header "x-e2e-header" to "present"
* I open the request body section
* I choose the JSON body type
* I enter the request body "{\"probe\":true}"
* I send the request
* The response status is "200"
* The response body contains "x-e2e-header"
* The response body contains "present"
* No service worker errors were recorded
