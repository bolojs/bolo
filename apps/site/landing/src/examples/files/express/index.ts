import express from "express";

const app = express();

app.get("/", (_req, res) => {
  res.json({ ok: true, runtime: "browser" });
});

app.listen(3000, () => console.log("express listening on 3000"));
