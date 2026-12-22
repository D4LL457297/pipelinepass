import express from "express";

const app = express();
app.get("/", (_req, res) => {
  res.send("ok\n");
});

const port = Number(process.env.PORT) || 3000;
app.listen(port, "0.0.0.0");
