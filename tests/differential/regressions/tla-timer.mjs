console.log("L0");
setTimeout(() => console.log("L1"), 20);
await new Promise((resolve) => setTimeout(resolve, 40));
console.log("L2");
