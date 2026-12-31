// The same 24-unit grid is used in both the operator and trader workspaces.
const paths = {
  overview: 'M3 3h7v8H3z M14 3h7v5h-7z M3 15h7v6H3z M14 12h7v9h-7z',
  traders: 'M15 20v-1a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v1 M12 7.6a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0 M16 4.5a3.4 3.4 0 0 1 0 6.5 M17 14a5.5 5.5 0 0 1 5 5v1',
  accounts: 'M4 6v13c0 1 1 2 2 2h13a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2H6c-2 0-3-3 0-3h11v3 M21 12h-5a2 2 0 1 0 0 4h5',
  orders: 'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21z M9 8h6 M9 12h6',
  audit: 'M4 4v5h5 M4 9a8.5 8.5 0 1 1 0 7 M12 7.5V12l3 2',
  risk: 'M12 2 3.5 5.5V11c0 5.4 4 8.6 8.5 11 4.5-2.4 8.5-5.6 8.5-11V5.5L12 2z M8.8 12l2.2 2.2 4.7-5',
  payouts: 'M3 6h18v12H3z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M6 12h.1 M18 12h.1',
  grants: 'M3 8h18v4H3z M5 12v9h14v-9 M12 8v13 M12 8c-.2-2-1-5-4-5s-3 5 1 5 M12 8c.2-2 1-5 4-5s3 5-1 5',
  cases: 'M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6z M4 10h16',
  affiliates: 'M9 15l6-6 M10 7l2-2a5 5 0 0 1 7 7l-2 2 M7 10l-2 2a5 5 0 0 0 7 7l2-2',
  settings: 'M4 6h5 M15 6h5 M4 12h9 M19 12h1 M4 18h1 M11 18h9 M9 3v6 M15 9v6 M8 15v6',
  providers: 'M6 4h5v5H6z M13 15h5v5h-5z M11 6h5v6 M13 18H8v-6',
  fills: 'M4 7v10 M2 9h4v5H2z M12 2v13 M10 5h4v7h-4z M20 8v14 M18 12h4v6h-4z',
  checkout: 'M2 4h3l3 12h11l3-9H6 M10 20a1 1 0 1 1-2 0 1 1 0 0 1 2 0 M20 20a1 1 0 1 1-2 0 1 1 0 0 1 2 0',
  support: 'M4 17v-3 M20 17v-3 M4 14V11a8 8 0 1 1 16 0v4c0 5-3 6-8 6 M4 12h3v5H4 M20 12h-3v5h3',
  x:'M6 6l12 12 M6 18 18 6',
  reload:'M20.5 4v6h-6 M20 10a8.4 8.4 0 1 0-1.2 7',
  down:'m7 10 5 5 5-5', more:'m10 6 6 6-6 6',
  arrow:'M4 12h16 M14 6l6 6-6 6',
  up:'M5 19 19 5 M6 5h13v13', plus:'M12 5v14 M5 12h14',
  calendar:'M4 6h16v15H4z M8 3v5 M16 3v5 M4 11h16',
  menu:'M3 6h18 M3 12h18 M3 18h18',
  search:'M18 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
  download:'M12 3v12 M6 9l6 6 6-6 M4 15v5h16v-5',
  alert:'M12 3 2 20h20L12 3z M12 9v4 M12 16v.5',
  spark:'M10 5c-.4 5.5-2.5 8-8 8 5.5.4 7.6 2.5 8 8 .4-5.5 2.5-7.6 8-8-5.5 0-7.6-2.5-8-8z M19 2v6 M16 5h6',
  check:'m4 12 5 5L20 6',
  ledger:'M5 3h14v18H5z M8 7h8 M8 11h8 M8 15h5',
  user:'M5 21v-2c0-3 3-5 7-5s7 2 7 5v2 M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  swap:'M4 8h15l-3-3 M20 16H5l3 3',
}

/** Inline stroke icons inherit the surrounding action color. */
export function icon(key, size = 18) {
  return '<svg aria-hidden="true" focusable="false" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="' + (paths[key] || paths.ledger) + '"/></svg>'
}
