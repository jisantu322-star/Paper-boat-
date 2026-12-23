import crypto from 'crypto';

function verifySign(params, secretKey) {
  const receivedSign = params.sign;
  if (!receivedSign) return false;
  const sortedKeys = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '' && k !== 'sign' && k !== 'sign_type')
    .sort();
  const str = sortedKeys.map((k) => `${k}=${params[k]}`).join('&') + `&key=${secretKey}`;
  const computed = crypto.createHash('md5').update(str).digest('hex');
  return computed.toLowerCase() === String(receivedSign).toLowerCase();
}

function phoneKey(phone) {
  return String(phone || '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).send('Method not allowed');
  }

  const PAY_KEY = process.env.WATCHPAY_PAY_KEY || '8979d78b437948f18c14628ff1ad5f41';
  const DB_URL = (process.env.FIREBASE_DB_URL || 'https://paper-boat-6593b-default-rtdb.asia-southeast1.firebasedatabase.app').replace(/\/+$/, '');
  const params = req.body || {};

  if (!verifySign(params, PAY_KEY)) {
    return res.status(400).send('invalid sign');
  }

  if (String(params.tradeResult) === '1') {
    const orderNo = String(params.mchOrderNo || '');
    const amount = Number(params.amount || 0);
    console.log('Paper Boat Payment Success:', orderNo, amount);

    try {
      // 1. Log to watchpay_logs
      await fetch(`${DB_URL}/watchpay_logs/${encodeURIComponent(orderNo)}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderNo,
          amount,
          status: 'Approved',
          updatedAt: Date.now(),
        }),
      });

      // 2. Read recharge record to get phone & avoid double-crediting
      const recRes = await fetch(`${DB_URL}/recharges/${encodeURIComponent(orderNo)}.json`);
      const recData = recRes.ok ? await recRes.json() : null;

      if (recData && recData.status !== 'Approved') {
        await fetch(`${DB_URL}/recharges/${encodeURIComponent(orderNo)}.json`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: 'Approved',
            paidAmount: amount || Number(recData.amount || 0),
            approvedAt: Date.now(),
          }),
        });

        const pKey = phoneKey(recData.phone);
        const creditAmt = amount > 0 ? amount : Number(recData.amount || 0);
        if (pKey && creditAmt > 0) {
          const userRes = await fetch(`${DB_URL}/users/${pKey}.json`);
          const userData = userRes.ok ? await userRes.json() : null;
          if (userData && typeof userData === 'object') {
            const nextWallet = Number(userData.walletBalance || 0) + creditAmt;
            const nextRecharge = Number(userData.rechargeBalance || 0) + creditAmt;
            const nextTx = Array.isArray(userData.transactions) ? userData.transactions : [];
            nextTx.unshift({
              type: 'in',
              title: 'WatchPay Recharge',
              amount: creditAmt,
              time: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
            });
            await fetch(`${DB_URL}/users/${pKey}.json`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                walletBalance: nextWallet,
                rechargeBalance: nextRecharge,
                transactions: nextTx,
                updatedAt: new Date().toISOString(),
              }),
            });
          }
        }
      }
    } catch (e) {
      console.error('Firebase webhook error:', e.message);
    }
  }

  return res.status(200).send('success');
}
