// Přeexport jádra podmíněné logiky pro Node testy (issue #121).
// V prohlížeči tuto URL obsluhuje src/server.js přímo souborem src/domain/form-rules.js
// (routa je před express.static), takže logika existuje jen jednou.
export * from '../../../src/domain/form-rules.js';
