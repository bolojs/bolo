interface User {
  name: string;
  role: "admin" | "guest";
}

const greet = (user: User): string => `hello, ${user.name} (${user.role})`;

// Plain JS in the same file — node strips the types and runs it.
const versions = { node: process.version, runtime: "browser" };

console.log(greet({ name: "from TypeScript", role: "admin" }));
console.log("plain JS still works:", versions.runtime);
console.log("node " + versions.node);
