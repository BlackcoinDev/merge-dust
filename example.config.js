export default {
  host: 'localhost',
  port: 15715,
  user: 'your_username',
  pass: 'your_password',
  rpcwallet: 'DevFundSwapping',  // Add your wallet name here, make sure it is loaded
  dustThreshold: 100000,
  maxNumUtxos: 677,  // Max dust UTXOs per consolidation transaction (min 2)
  feeRateSatPerVb: 110,  // Fee rate in sat/vB (keep >= node min relay fee, 100 sat/vB by default)
  sourceAddress: '',  // Optional exact address to consolidate (empty = first eligible address)
  intervalMinutes: 0,  // Set to 0 to run once, or specify minutes between runs (e.g., 60 for hourly)
  opReturnMessage: 'Blackcoin More 26.2.0 or 28.4.0 -> upgrade to 26.2.2 or 28.4.2 for BPoSv32 HardFork',  // Optional UTF-8 OP_RETURN message (max 220 bytes payload; leave empty to disable)
  dryRun: false  // true = build, sign, decode, and print summary without broadcasting
};
