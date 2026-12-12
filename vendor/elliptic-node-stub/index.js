'use strict';
// vet402: elliptic (GHSA-848j-6mx2-7j84, no fixed release) is only reached by
// @phala/dcap-qvl's browser fallback. vet402 runs on Node, where dcap-qvl uses
// node:crypto. If any code path ever constructs an EC here, throw: dcap-qvl
// catches it and returns false, so verification fails closed.
function ec() {
  throw new Error('elliptic is disabled in vet402; use node:crypto');
}
module.exports = { ec: ec, eddsa: ec };
