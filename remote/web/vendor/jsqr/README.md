jsQR 1.4.0 (https://github.com/cozmo/jsQR), Apache-2.0 (LICENSE here), `dist/jsQR.js` of the npm package byte for byte, except that five lines (1, 9924-9927: long identifiers that the commit's secret-guard takes for a token) end in the comment `// secret-guard:allow`.
Why: Safari on iOS has no `BarcodeDetector`; the installed app reads the computer's QR with this. It reaches only `qr.js`
(src/qr-decode.ts), which the page loads when "Ler o QR" is tapped. To update: replace jsQR.js and keep the sha256 below.
sha256 of jsQR.js: 73785d9b7045a338d1125789cad28696ea95afdec01df598bf964b48b68b131f (the test remote.web-qr.test.ts pins it).  secret-guard:allow
