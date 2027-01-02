/**
 * ofxParser.js
 * Parser ligero para estados de cuenta bancarios en formato OFX / QFX (SGML v1 y XML v2).
 * Extrae transacciones <STMTTRN>, fecha, monto, comercio/memo, moneda y saldo final del estado.
 */

function extractTag(block, tag) {
  const xmlRe = new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`, 'i');
  const mXml = block.match(xmlRe);
  if (mXml) return mXml[1].trim();

  const sgmlRe = new RegExp(`<${tag}>([^<\\r\\n]+)`, 'i');
  const mSgml = block.match(sgmlRe);
  return mSgml ? mSgml[1].trim() : '';
}

function parseOfxDate(raw = '') {
  const digits = String(raw).replace(/[^0-9]/g, '');
  if (digits.length < 8) return '';
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

export function parseOfxText(ofxText = '', targetAccount = '') {
  if (!ofxText) {
    return { currency: 'USD', ledgerBalance: null, ledgerDate: '', transactions: [] };
  }

  const currency = extractTag(ofxText, 'CURDEF') || 'USD';
  const ledgerAmtRaw = extractTag(ofxText, 'BALAMT');
  const ledgerBalance = ledgerAmtRaw !== '' && !Number.isNaN(parseFloat(ledgerAmtRaw))
    ? Math.round(parseFloat(ledgerAmtRaw) * 100) / 100
    : null;
  const ledgerDate = parseOfxDate(extractTag(ofxText, 'DTASOF'));

  const blocks = ofxText.match(/<STMTTRN>[\s\S]*?(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>|$)/gi) || [];
  const transactions = [];

  for (const block of blocks) {
    const date = parseOfxDate(extractTag(block, 'DTPOSTED'));
    const amtRaw = extractTag(block, 'TRNAMT');
    const amountNum = parseFloat(String(amtRaw).replace(/,/g, ''));
    if (!date || Number.isNaN(amountNum) || amountNum === 0) continue;

    const name = extractTag(block, 'NAME');
    const memo = extractTag(block, 'MEMO');
    const fitid = extractTag(block, 'FITID');
    const trnType = extractTag(block, 'TRNTYPE').toUpperCase();
    const isIncome = amountNum > 0 || trnType === 'CREDIT' || trnType === 'DEP';
    const absAmt = Math.round(Math.abs(amountNum) * 100) / 100;

    if (isIncome && amountNum > 0) {
      transactions.push({
        type: 'income',
        date,
        amount: absAmt,
        account: targetAccount,
        description: name || memo || 'Ingreso OFX',
        payee: name || memo || 'Ingreso OFX',
        category: 'Ingreso',
        subcategory: '',
        notes: memo && memo !== name ? memo : (fitid ? `OFX ${fitid}` : 'Importado OFX'),
        device: 'OFX Import'
      });
    } else {
      transactions.push({
        type: 'expense',
        date,
        amount: absAmt,
        account: targetAccount,
        category: 'Varias',
        subcategory: 'Importado OFX',
        payee: name || memo || 'Cargo OFX',
        notes: memo && memo !== name ? memo : (fitid ? `OFX ${fitid}` : 'Importado OFX'),
        device: 'OFX Import'
      });
    }
  }

  return {
    currency,
    ledgerBalance,
    ledgerDate,
    transactions
  };
}
