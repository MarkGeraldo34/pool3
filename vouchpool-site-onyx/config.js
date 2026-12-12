// Edit this file when you move from the local chain to the testnet.
window.VOUCHPOOL_CONFIG = {
  appName: "Vouch Pool",

  // The realm's path on chain. Locally this is gno.land/r/dev/vouchpool.
  // On the testnet use the path you deployed, e.g. gno.land/r/g1youraddress/vouchpool
  realm: "gno.land/r/g1ej2qfqhd60r0m89ra6halql9h4jyhxvd7yh2qk/vouchpool2",

  // Chain ID shown in commands and checked against the wallet's network.
  // Local gnodev uses "dev". For the testnet, use the current chain ID from
  // https://docs.gno.land/resources/gnoland-networks/
  chainId: "onyx-1",

  // Public RPC address printed in the "Copy gnokey command" buttons.
  // The website itself reads the chain through /api/rpc (see README-site.md).
  publicRpc: "https://rpc.onyx.testnets.gno.land:443",

  // Reads go through the site's own /api/rpc endpoint.
  proxyPath: "/api/rpc",

  // Verifier function (checks the Telegram identity and marks the address on chain).
  verifyPath: "/api/verify",

  // Set to true once the realm at the path above is v3 or newer: it adds
  // reports (2 reports freeze a post), a proof fingerprint (SHA-256) that is
  // locked after the first vouch or deposit, and one-deposit-at-a-time rules.
  // Leave it false for the older vouchpool2 realm, which has none of these.
  realmV3: false,

  // Transaction fee settings sent to the wallet. If the wallet says the fee is
  // too low, raise gasFee. Units are ugnot.
  gasFee: 1000000,
  gasWanted: 20000000,

  // Where people go to get verified as a voucher, for example a link to your
  // Telegram bot like "https://t.me/YourBotName". Leave empty until it exists.
  verifierUrl: ""
};
