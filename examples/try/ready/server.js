const express = require("express");

const app = express();
app.get("/", (req, res) => res.send("ok"));

// Listens only when started (npm start), so the tests can load the app and exit when they're done
if (require.main === module) app.listen(Number(process.env.PORT) || 3000, "0.0.0.0");
module.exports = app;
