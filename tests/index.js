'use strict';

const fs = require('node:fs');
const path = require('node:path');

fs.readdirSync(__dirname)
  .filter(function (file) { return file.endsWith('.test.js'); })
  .sort()
  .forEach(function (file) {
    require(path.join(__dirname, file));
  });
