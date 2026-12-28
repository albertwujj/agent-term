// The first of the panel's code to run. A panel opened after an update is newer than
// the extension it is in, until that is loaded again: it may lack a permission the
// panel's code counts on as it starts. None of that code runs then, and the panel
// asks to be loaded.

import { askToLoad, newerIn } from './newer';

if (newerIn(document.head.innerHTML) === 'extension') askToLoad(document.getElementById('sheet'));
else require('./panel');
