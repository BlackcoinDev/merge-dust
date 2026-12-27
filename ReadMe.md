**Node.js script to merge dust UTXOs.**

* This script finds all unspent UTXOs, sorts them by address.
* It selects an address with two or more dust inputs (configurable threshold).
* It builds a transaction with up to `maxNumUtxos` UTXOs (default: 677) from the selected address.
* The script sends the transaction and displays the transaction ID.
* Can run once or continuously with configurable intervals.
* WARNING: This is done without user intervention!

## Requirements

* Node.js LTS (20.x or later, use nvm if possible)
* Blackcoin More v26.2.0 or later RPC server

## Setup

1. Copy example.config.js to config.js

```bash
cp example.config.js config.js
```

2. Update config.js with your settings:
   * `host`: RPC server host (default: localhost)
   * `port`: RPC server port (default: 15715)
   * `user`: RPC username
   * `pass`: RPC password
   * `rpcwallet`: Your wallet name (check ~/.blackmore/wallets/ for mainnet or ~/.blackmore/testnet/wallets/ for testnet)
   * `dustThreshold`: Maximum satoshi value to consider as dust (default: 100000)
   * `maxNumUtxos`: Maximum number of dust UTXOs to include in a single transaction (default: 677, min: 2)
   * `feeRateSatPerVb`: Fee rate in satoshis per vbyte (default: 110, positive integer). Keep at or above the node's minimum relay fee (`100` sat/vB by default), otherwise `sendrawtransaction` will reject the transaction. Dust checks always use the node's `DUST_RELAY_TX_FEE` (`100` sat/vB).
   * `sourceAddress`: Optional exact address to consolidate (default: `''`). When set, the script only considers that address and returns without sending for that run if it is absent or has fewer than 2 eligible dust UTXOs.
   * `intervalMinutes`: How often to check for dust UTXOs
     * Set to `0` to run once and exit
     * Set to `60` to run every hour
     * Set to `1440` to run once daily
   * `opReturnMessage`: Optional UTF-8 message to attach as an `OP_RETURN` output (max 220-byte payload, fitting inside the 223-byte `OP_RETURN` script limit; set to `''` to disable). `example.config.js` intentionally ships with a default BPoSv32 upgrade notice enabled — review, change, or clear it before running (adds 95 bytes / 10,450 sat per transaction at the default `110` sat/vB fee rate). Automatically checked against the 400,000 weight-unit standard transaction limit and dust/fee coverage; omitted with a warning if it does not fit.
   * `dryRun`: Set to `true` to build, sign, decode, run all checks, and print a summary without broadcasting (default: `false`). Signing still requires an unlocked wallet so `vsize`/`weight` are accurate.

3. Ensure your wallet is loaded and unlocked before running the script

4. Make sure your blackmore.conf has at least:

```
server=1
daemon=1
rpcuser=yourusername
rpcpassword=yourpassword
```

## How to run

Install dependencies:

```bash
npm install
```

Run once:

```bash
npm run start
# or
node index.js
```

## Continuous Mode

Set `intervalMinutes` in config.js to enable continuous monitoring:

```javascript
intervalMinutes: 60  // Check every hour
```

When running in continuous mode:
* The script will run immediately on startup
* It displays a countdown timer showing when the next check will run
* The timer updates every 10 seconds
* Press Ctrl+C to stop the script

## Example Output

```
Continuous mode enabled. Will check for dust UTXOs every 60 minutes.
Press Ctrl+C to stop.

Searching for Addresses with UTXOs with amount less than or equal to 100000
Found 345 total UTXOs
Address BKDvboD1CzZ5KycP1FRSXRoi7XXhHoQhS1 has 42 dust UTXOs
Found 1 addresses with multiple dust UTXOs
Selecting up to 677 from 42 dust UTXOs for address: BKDvboD1CzZ5KycP1FRSXRoi7XXhHoQhS1
Selected 42 UTXOs, total input amount: 3150000 sat (0.0315 BLK)
[12/6/2025, 2:30:45 PM] Next check in 0h 59m 50s
[12/6/2025, 2:30:55 PM] Next check in 0h 59m 40s
```

## Troubleshooting

* **"Wallet is locked" error**: Unlock your wallet with:

```bash
blackmore-cli -rpcwallet=YourWalletName walletpassphrase "your-passphrase" 300
```

* **No dust found**: Adjust the `dustThreshold` in config.js to a higher value

* **Script stops**: Check that your RPC credentials are correct and the wallet is loaded

## How the Script Works

1. **Fetches UTXOs**: Retrieves all unspent transaction outputs from your wallet via RPC
2. **Groups by address**: Organizes UTXOs by their addresses
3. **Identifies dust**: Finds addresses with multiple UTXOs below the dust threshold
4. **Selects UTXOs**: Picks up to `maxNumUtxos` dust UTXOs (default: 677) from `sourceAddress` (if set) or the first eligible address
5. **Calculates fees**: Creates a transaction to estimate virtual size and calculates transaction fees (`feeRateSatPerVb` sat/vbyte + 100 sat minimum; default `110`)
6. **Adjusts amount**: Recreates the transaction with the calculated fee deducted from the output
7. **Signs & sends**: Signs the transaction with your wallet's private key and broadcasts it (or prints a summary and skips broadcast when `dryRun` is `true`)
8. **Displays TXID**: Shows the transaction ID upon successful broadcast

## Important Notes

* **Wallet must be loaded**: Ensure your wallet specified in `rpcwallet` is loaded in the Blackcoin daemon
* **Wallet must be unlocked**: For signing transactions (including when `dryRun` is `true`), your wallet must be unlocked (see Troubleshooting)
* **Automatic execution**: The script sends transactions without user confirmation
* **Spendable inputs only**: Non-spendable UTXOs reported by `listunspent` are skipped, and incomplete signatures abort the run
* **RPC connection**: Requires an RPC connection to the Blackcoin More daemon on the configured host and port
* **Maximum UTXOs per transaction**: Defaults to 677 (configurable via `maxNumUtxos`; final tx must stay within the 400,000 weight-unit standard limit)

## Configuration Limits

* `dustThreshold`: Can be any positive integer in satoshis (1 to 100,000,000)
  * Recommended range: 20,000 to 100,000,000 satoshis (at 110 sat/vB, P2PKH inputs cost ~16,280 sat each to spend)
  * Each satoshi = 0.00000001 BLK
* `intervalMinutes`: Can be any positive integer or 0
  * Practical minimum: 5 minutes (for testing)
  * Recommended for production: 60+ minutes

## Deployment

You can run this script as a background service or schedule it with cron:

```bash
# Run every hour via cron
0 * * * * cd /path/to/merge-dust && npm run start
```

Or use a process manager like PM2:

```bash
pm2 start index.js --name merge-dust
```
