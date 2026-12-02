# Next.js Pages Router (next-server N1)

Boots a create-next-app Pages tree (inline template from `@bolojs/next-server`)
inside a container and verifies the emulated Next dev server end to end: a
rendered page, a `getStaticProps` route, and a working API route.

## Serve a create-next-app Pages tree

* I boot a container
* I mount the next template files
* I install packages "react,react-dom"
* A request to the sandbox origin "/__next/blog/5" returns "Post #5"
* A request to the sandbox origin "/__next/api/hello" returns "bolo Next API"
* The next preview iframe shows "Welcome to Next.js on bolo"

## Unknown routes return 404

* I boot a container
* I mount the next template files
* A request to the sandbox origin "/__next/no/such/route" returns status "404"

## Serve an App Router tree

* I boot a container
* I mount the next app router template files
* I install packages "react,react-dom"
* A request to the sandbox origin "/__next/api/echo/42" returns "\"id\":\"42\""
* The next preview iframe at "/" shows "App Router home"
* The next preview iframe at "/about" shows "App Router grouped about"
* The next preview iframe at "/blog/42" shows "App Router post 42"
