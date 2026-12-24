const fs = require('fs');
require('is-odd');  // a development package
fs.writeFileSync('generated.json', JSON.stringify({ text: fs.readFileSync('template.txt', 'utf8') }));
