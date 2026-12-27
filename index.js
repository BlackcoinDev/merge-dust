import { Client } from "node-blackcoin-more";

import clientConfig from './config.js';

// Validate that all required configuration values are present
if (!clientConfig.user || !clientConfig.pass || !clientConfig.host || !clientConfig.port || !clientConfig.rpcwallet) {
  console.log(`Config is missing values. Make sure host, port, user, pass, and rpcwallet are filled in.`);
  process.exit(0);
}

// Initialize RPC client with configuration
const client = new Client(clientConfig);

// Construct the wallet path for RPC calls (required by Blackcoin More)
const walletPath = `/wallet/${clientConfig.rpcwallet}`;

/**
 * Fetch all unspent transaction outputs (UTXOs) from the wallet
 * @returns {Promise<Array>} Array of UTXO objects
 */
function getUnspent() {
  return new Promise((resolve, reject) => {
    client.rpc.call('listunspent', [], function(data){
      resolve(data);
    }, reject, walletPath);
  });
}

/**
 * Create a raw transaction from selected UTXOs
 * @param {Array} utxos - Array of {txid, vout} objects to spend
 * @param {Object} output - Object with address as key and amount (in BLK) as value
 * @returns {Promise<String>} Raw transaction hex string
 */
function createRawTxn(utxos, output) {
  return new Promise((resolve, reject) => {
    client.rpc.call('createrawtransaction', [utxos, output], function(data){
      resolve(data);
    }, reject, walletPath);
  });
}

/**
 * Decode a raw transaction to inspect its properties (size, inputs, outputs)
 * @param {String} raw - Raw transaction hex string
 * @returns {Promise<Object>} Decoded transaction object
 */
function decodeRawTxn(raw) {
  return new Promise((resolve, reject) => {
    client.rpc.call('decoderawtransaction', [raw], function(data){
      resolve(data);
    }, reject, walletPath);
  });
}

/**
 * Sign a raw transaction with the wallet's private keys
 * @param {String} raw - Raw transaction hex string
 * @returns {Promise<Object>} Signed transaction object with hex property
 */
function signRawTxn(raw) {
  return new Promise((resolve, reject) => {
    client.rpc.call('signrawtransactionwithwallet', [raw], function(data){
      resolve(data);
    }, reject, walletPath);
  });
}

/**
 * Broadcast a signed transaction to the network
 * @param {String} raw - Signed transaction hex string
 * @returns {Promise<String>} Transaction ID (TXID)
 */
function sendRawTxn(raw) {
  return new Promise((resolve, reject) => {
    client.rpc.call('sendrawtransaction', [raw], function(data){
      resolve(data);
    }, reject, walletPath);
  });
}

const SATOSHIS_PER_BLK = 100000000;

/**
 * Convert a BLK amount from JSON (a JavaScript number) to integer satoshis
 * without floating-point rounding errors.
 * @param {number|string} blkAmount - Amount in BLK
 * @returns {number} Amount in satoshis
 */
function toSatoshis(blkAmount) {
  return Math.round(Number(blkAmount) * SATOSHIS_PER_BLK);
}

/**
 * Format integer satoshis as an exact 8-decimal BLK string for RPC calls.
 * @param {number} sats - Amount in satoshis
 * @returns {string} Amount in BLK with 8 decimal places
 */
function formatBlk(sats) {
  const whole = Math.floor(sats / SATOSHIS_PER_BLK);
  const fraction = String(sats % SATOSHIS_PER_BLK).padStart(8, '0');
  return `${whole}.${fraction}`;
}

/**
 * Main function to find and merge dust UTXOs
 * Performs the following steps:
 * 1. Fetch all UTXOs from wallet
 * 2. Identify dust UTXOs (below threshold)
 * 3. Find addresses with multiple dust UTXOs
 * 4. Create transaction to consolidate dust
 * 5. Calculate fees and adjust output amount
 * 6. Sign and broadcast the transaction
 */
async function mergeDustUTXOs() {
  let dustAmount;

  // Parse dust threshold from config, default to 100000 satoshis if not specified
  dustAmount = Number(clientConfig.dustThreshold ?? 100000);

  // Validate that dust amount is a whole number between 1 and 100000000 satoshis
  if (!Number.isInteger(dustAmount) || dustAmount <= 0 || dustAmount > 100000000) {
    console.error('dustThreshold must be a whole number between 1 and 100000000 satoshis.');
    process.exit(1);
  }

  // Parse max UTXOs per transaction from config, default to 677 if not specified
  const MaxNumUtxos = Number(clientConfig.maxNumUtxos ?? 677);
  if (!Number.isInteger(MaxNumUtxos) || MaxNumUtxos < 2) {
    console.error('maxNumUtxos must be a whole number of at least 2.');
    process.exit(1);
  }

  // Parse fee rate in sat/vB from config, default to 110 if not specified
  const feeRateSatPerVb = Number(clientConfig.feeRateSatPerVb ?? 110);
  if (!Number.isInteger(feeRateSatPerVb) || feeRateSatPerVb <= 0) {
    console.error('feeRateSatPerVb must be a positive whole number.');
    process.exit(1);
  }

  // Parse optional sourceAddress filter (exact match, no fallback when set)
  const sourceAddress = clientConfig.sourceAddress ?? '';
  if (typeof sourceAddress !== 'string') {
    console.error('sourceAddress must be a string.');
    process.exit(1);
  }

  // Parse optional dryRun flag (skips broadcast only; signing still needs an unlocked wallet)
  const dryRun = clientConfig.dryRun ?? false;
  if (typeof dryRun !== 'boolean') {
    console.error('dryRun must be a boolean (true or false).');
    process.exit(1);
  }

  // Optional OP_RETURN message (UTF-8 encoded, max 220-byte payload inside MAX_OP_RETURN_RELAY = 223 script bytes)
  const MAX_OP_RETURN_PAYLOAD_BYTES = 220;
  const MAX_STANDARD_TX_WEIGHT = 400000;
  const DUST_RELAY_FEE_SAT_PER_VB = 100; // DUST_RELAY_TX_FEE = 100,000 sat/kvB
  let opReturnHex = '';
  if (typeof clientConfig.opReturnMessage === 'string' && clientConfig.opReturnMessage.length > 0) {
    const opReturnBuf = Buffer.from(clientConfig.opReturnMessage, 'utf8');
    if (opReturnBuf.length > MAX_OP_RETURN_PAYLOAD_BYTES) {
      console.error(`opReturnMessage is ${opReturnBuf.length} bytes, exceeding the ${MAX_OP_RETURN_PAYLOAD_BYTES}-byte OP_RETURN payload limit (223-byte script limit).`);
      process.exit(1);
    }
    opReturnHex = opReturnBuf.toString('hex');
    console.log(`OP_RETURN message enabled (${opReturnBuf.length} bytes): ${clientConfig.opReturnMessage}`);
  }

   // Step 1: Fetch all UTXOs and sort by address
   console.log(`Searching for Addresses with UTXOs with amount less than or equal to ${dustAmount}`);
   let addressesWithDust = [];
   const list = await getUnspent();
   console.log(`Found ${list.length} total UTXOs`);
   const spendableList = list.filter((utxo) => utxo.spendable !== false);
   if (spendableList.length !== list.length) {
     console.log(`Skipping ${list.length - spendableList.length} non-spendable UTXOs`);
   }
   
   // Group UTXOs by address and identify which addresses have dust
   const sortedByAddress = spendableList.reduce( (accumulator, utxo) => {
     const address = utxo.address;
     const amount = toSatoshis(utxo.amount);
     
     // Track addresses that have at least one dust UTXO
     if (amount <= dustAmount && !addressesWithDust.includes(address)) {
       addressesWithDust.push(address);
     }
     
     // Group UTXOs by address
     if (!accumulator[address]) {
       accumulator[address] = [];
     }
     accumulator[address].push(utxo);
     return accumulator;
   }, {});

   // No dust found at all
   if (addressesWithDust.length === 0) {
     console.log('No address with dust found.');
     return;
   }

   // Step 2: Filter to only addresses with MULTIPLE dust UTXOs
   // We need at least 2 dust UTXOs to make consolidation worthwhile
   addressesWithDust = [];
   for (const address in sortedByAddress) {
     const utxoArray = sortedByAddress[address];
     
     // Filter this address's UTXOs to only include dust
     const dustArray = utxoArray.filter( utxo => {
       const amount = toSatoshis(utxo.amount);
       if ( amount <= dustAmount ) return utxo;
     });
     
     console.log(`Address ${address} has ${dustArray.length} dust UTXOs`);
     
     // Keep only addresses with 2+ dust UTXOs
     if (dustArray.length > 1) {
       sortedByAddress[address] = dustArray;
       addressesWithDust.push(address);
     } else {
       delete sortedByAddress[address];
     }
   }

   console.log(`Found ${addressesWithDust.length} addresses with multiple dust UTXOs`);

  // No addresses with multiple dust UTXOs to consolidate
  if (addressesWithDust.length === 0) {
    console.log('No addresses with multiple dust UTXOs found.');
    return;
  }

  // Step 3: Select target address (exact sourceAddress if configured, otherwise first eligible)
  let addresses;
  if (sourceAddress.length > 0) {
    if (!Object.prototype.hasOwnProperty.call(sortedByAddress, sourceAddress)) {
      console.log(`Configured sourceAddress ${sourceAddress} has fewer than 2 eligible dust UTXOs (or no UTXOs in wallet).`);
      return;
    }
    addresses = sourceAddress;
  } else {
    addresses = addressesWithDust[0];
  }
  const selectedDustArray = sortedByAddress[addresses];

  const selectedUtxos = [];
  let fee = 0;
  let total = 0;

  // Step 4: Select up to MaxNumUtxos dust UTXOs
   console.log(`Selecting up to ${MaxNumUtxos} from ${selectedDustArray.length} dust UTXOs for address: ${addresses}`);
   
   // Pop UTXOs from the array and build transaction input list
   while (selectedUtxos.length < MaxNumUtxos && selectedDustArray.length > 0) {
     const utxo = selectedDustArray.pop();
     const amount = toSatoshis(utxo.amount);
     
     // Add to transaction inputs (txid and vout index)
     selectedUtxos.push({txid: utxo.txid, vout: utxo.vout});
     total = total + amount;
   }
   console.log(`Selected ${selectedUtxos.length} UTXOs, total input amount: ${total} sat (${total / 100000000} BLK)`);

   // Step 5: Create initial transaction to estimate fees
   console.log(`Creating txn to send ${selectedUtxos.length} UTXOs to ${addresses}`);
   
   const send = {};
   let sendAmount = formatBlk(total - fee); // Exact 8-decimal BLK string for RPC
   send[addresses] = sendAmount;
   if (opReturnHex) {
     send.data = opReturnHex;
   }
   console.log(`Initial send amount (before fee calc): ${sendAmount} BLK`);

  const buildSignDecode = async (outputs) => {
    const raw = await createRawTxn(selectedUtxos, outputs).catch((err) => {
      console.error('Error creating raw transaction:', err.message);
      process.exit(1);
    });
    const signed = await signRawTxn(raw).catch((err) => {
      console.error('Error signing transaction:', err.message);
      if (err.code === -13) {
        console.error('Hint: Wallet is locked. Unlock with: blackmore-cli -rpcwallet=' + clientConfig.rpcwallet + ' walletpassphrase "<passphrase>" 300');
      }
      process.exit(1);
    });
    if (!signed.complete) {
      const details = Array.isArray(signed.errors) && signed.errors.length > 0
        ? signed.errors.map((e) => e.error || JSON.stringify(e)).join('; ')
        : 'wallet could not sign all inputs';
      console.error(`Error signing transaction: incomplete signatures (${details})`);
      process.exit(1);
    }
    const dec = await decodeRawTxn(signed.hex).catch((err) => {
      console.error('Error decoding transaction:', err.message);
      process.exit(1);
    });
    return { raw, signed, decoded: dec };
  };

  const getTxWeight = (dec) => (typeof dec.weight === 'number' ? dec.weight : dec.size * 4);
  const getTxVsize = (dec) => (typeof dec.vsize === 'number' ? dec.vsize : Math.ceil(getTxWeight(dec) / 4));

  const getDustThresholdSat = (dec, destAddress) => {
    const out = (dec.vout || []).find((v) => v.scriptPubKey && v.scriptPubKey.address === destAddress);
    if (!out || !out.scriptPubKey.hex) return 18200; // conservative P2PKH fallback
    const spkLen = out.scriptPubKey.hex.length / 2;
    const txoutSize = 8 + (spkLen < 253 ? 1 : 3) + spkLen;
    const isWitness = typeof out.scriptPubKey.type === 'string' && out.scriptPubKey.type.startsWith('witness_');
    const spendInputSize = isWitness ? (32 + 4 + 1 + Math.floor(107 / 4) + 4) : (32 + 4 + 1 + 107 + 4);
    return (txoutSize + spendInputSize) * DUST_RELAY_FEE_SAT_PER_VB;
  };

  // Sign the transaction to get the final size/weight (signatures add bytes)
  let opReturnStatus = opReturnHex ? 'included' : 'none';
  let { raw: rawTxn, signed: signedTxn, decoded } = await buildSignDecode(send);
  let txWeight = getTxWeight(decoded);

  // If the OP_RETURN output pushes the tx past MAX_STANDARD_TX_WEIGHT, drop it and re-measure
  if (send.data && txWeight > MAX_STANDARD_TX_WEIGHT) {
    console.warn(`Warning: Tx weight (${txWeight}) with OP_RETURN exceeds ${MAX_STANDARD_TX_WEIGHT}; omitting OP_RETURN.`);
    delete send.data;
    opReturnStatus = 'omitted (exceeded weight limit)';
    ({ raw: rawTxn, signed: signedTxn, decoded } = await buildSignDecode(send));
    txWeight = getTxWeight(decoded);
  }

   // Step 6: Calculate fee based on signed transaction virtual size (matches vsize-based relay fee)
   // Fee calculation: feeRateSatPerVb satoshis per vbyte + 100 satoshi minimum
   let txVsize = getTxVsize(decoded);
   console.log(`Txn size: ${decoded.size} (vsize: ${txVsize}, weight: ${txWeight})`);
   fee = (txVsize * feeRateSatPerVb) + 100;
   console.log(`Calculated Fee (${feeRateSatPerVb} sat/vB + 100 sat): ${fee} sat (${fee / 100000000} BLK)`);

   let dustThreshold = getDustThresholdSat(decoded, addresses);

   // If the extra OP_RETURN fee leaves a non-positive or dust output, drop it and re-measure
   if (send.data && total - fee < dustThreshold) {
     console.warn(`Warning: Remaining output (${total - fee} sat) after OP_RETURN fee is below dust threshold (${dustThreshold} sat); omitting OP_RETURN.`);
     delete send.data;
     opReturnStatus = 'omitted (below dust threshold after fee)';
     ({ raw: rawTxn, signed: signedTxn, decoded } = await buildSignDecode(send));
     txWeight = getTxWeight(decoded);
     txVsize = getTxVsize(decoded);
     fee = (txVsize * feeRateSatPerVb) + 100;
     dustThreshold = getDustThresholdSat(decoded, addresses);
     console.log(`Recalculated Fee (without OP_RETURN): ${fee} sat (${fee / 100000000} BLK)`);
   }

   if (total - fee < dustThreshold) {
     console.error(`Error: Total input (${total} sat) minus fee (${fee} sat) leaves ${total - fee} sat, below dust threshold (${dustThreshold} sat).`);
     process.exit(1);
   }

   // Adjust output amount to account for fees
   sendAmount = formatBlk(total - fee);
   console.log(`Final send amount: ${sendAmount} BLK`);

   // Step 7: Recreate the transaction with the corrected fee
   send[addresses] = sendAmount;
   ({ raw: rawTxn, signed: signedTxn, decoded } = await buildSignDecode(send));
   txWeight = getTxWeight(decoded);
   txVsize = getTxVsize(decoded);
   if (txWeight > MAX_STANDARD_TX_WEIGHT) {
     console.error(`Error: Final txn weight (${txWeight}) exceeds ${MAX_STANDARD_TX_WEIGHT}.`);
     process.exit(1);
   }
   console.log(`Final txn size: ${decoded.size} (vsize: ${txVsize}, weight: ${txWeight})`);

   // Step 8: Broadcast the transaction to the network (unless dryRun is enabled)
   if (dryRun) {
     console.log('\n--- Dry Run Summary ---');
     console.log(`Destination: ${addresses}`);
     console.log(`Inputs:      ${selectedUtxos.length}`);
     console.log(`Total in:    ${total} sat (${total / 100000000} BLK)`);
     console.log(`Fee:         ${fee} sat (${fee / 100000000} BLK) at ${feeRateSatPerVb} sat/vB + 100 sat`);
     console.log(`Size:        ${decoded.size} B (vsize: ${txVsize}, weight: ${txWeight})`);
     console.log(`OP_RETURN:   ${opReturnStatus}`);
     console.log(`Final out:   ${total - fee} sat (${sendAmount} BLK)`);
     console.log('Dry run enabled: broadcast skipped.');
     return;
   }

   const txid = await sendRawTxn(signedTxn.hex).catch((err) => {
     console.error('Error sending transaction:', err.message);
     process.exit(1);
   });
   console.log('Transaction sent successfully! TXID:', txid);
}

/**
 * Main entry point - handles continuous mode or single run
 */
async function main() {
  const intervalMinutes = clientConfig.intervalMinutes || 0;
  
  if (intervalMinutes > 0) {
    // Continuous mode: run repeatedly at specified interval
    console.log(`Continuous mode enabled. Will check for dust UTXOs every ${intervalMinutes} minutes.`);
    console.log('Press Ctrl+C to stop.\n');
    
    // Run immediately on startup
    await mergeDustUTXOs().catch(err => console.error('Error during dust merge:', err.message));
    
    // Calculate next run time
    let nextRunTime = new Date(Date.now() + intervalMinutes * 60 * 1000);
    
    // Show countdown every 10 seconds, updating the same line
    const countdownInterval = setInterval(() => {
      const now = new Date();
      const diff = nextRunTime - now;
      
      if (diff > 0) {
        const hours = Math.floor(diff / (1000 * 60 * 60));
        const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
        const seconds = Math.floor((diff % (1000 * 60)) / 1000);
        process.stdout.write(`\r[${now.toLocaleString()}] Next check in ${hours}h ${minutes}m ${seconds}s`);
      }
    }, 10000);
    
    // Schedule periodic runs
    setInterval(async () => {
      console.log(`\n--- Running dust merge at ${new Date().toLocaleString()} ---`);
      await mergeDustUTXOs().catch(err => console.error('Error during dust merge:', err.message));
      nextRunTime = new Date(Date.now() + intervalMinutes * 60 * 1000);
    }, intervalMinutes * 60 * 1000);
  } else {
    // Single run mode: execute once and exit
    await mergeDustUTXOs();
  }
}

// Start the application
main().catch(err => console.log(err));
