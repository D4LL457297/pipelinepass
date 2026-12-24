require('node:test')('the install script ran', () => { if (!require('../generated.json').text) throw new Error('empty'); });
