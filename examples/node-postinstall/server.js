// Written by the install script from template.txt: missing if the install ran without the source
const text = require('./generated.json').text;
require('http').createServer((req, res) => res.end(text)).listen(process.env.PORT || 3000, '0.0.0.0');
