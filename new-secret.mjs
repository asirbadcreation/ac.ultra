import {randomBytes} from 'node:crypto';
const A='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
console.log([...randomBytes(32)].map(b=>A[b%32]).join(''));
