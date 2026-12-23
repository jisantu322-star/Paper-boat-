import crypto from 'crypto';

function makeSign(params, secretKey) {
  const sortedKeys = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '' && k !== 'sign' && k !== 'sign_type')
    .sort();
  const str = sortedKeys.map((k) => `${k}=${params[k]}`).join('&') + `&key=${secretKey}`;
  return crypto.createHash('md5').update(str).digest('hex');
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { amount, userId, phone, orderId, gateway } = req.body || {};
    const numericAmount = Number(amount || 0);
    if (!numericAmount || numericAmount < 250) {
      return res.status(400).json({ error: 'Minimum recharge amount is ₹250' });
    }

    const DB_URL = (process.env.FIREBASE_DB_URL || 'https://paper-boat-6593b-default-rtdb.asia-southeast1.firebasedatabase.app').replace(/\/+$/, '');

    // Read WatchPay gateway config from Firebase if available
    let gwConfig = null;
    try {
      const gwRes = await fetch(`${DB_URL}/gateways/watchpay.json`);
      if (gwRes.ok) gwConfig = await gwRes.json();
    } catch (_) {}

    const WATCHPAY_DOMAIN = process.env.WATCHPAY_DOMAIN || 'https://api.wataiglobal.com';
    const MCH_ID = process.env.WATCHPAY_MCH_ID || gwConfig?.mchId || '222887002';
    const PAY_KEY = process.env.WATCHPAY_PAY_KEY || gwConfig?.apiKey || '8979d78b437948f18c14628ff1ad5f41';
    const proto = req.headers['x-forwarded-proto'] || 'https';
    const SITE_URL = `${proto}://${req.headers.host}`;

    const cleanPhone = String(phone || userId || 'guest').replace(/[^a-zA-Z0-9_-]/g, '_');
    const mchOrderNo = orderId || `PB_${cleanPhone}_${Date.now()}`;
    const now = new Date().toISOString().replace('T', ' ').substring(0, 19);

    const payload = {
      version: '1.0',
      mch_id: MCH_ID,
      notify_url: `${SITE_URL}/api/webhook`,
      page_url: `${SITE_URL}/`,
      mch_order_no: mchOrderNo,
      pay_type: gateway === 'gateway2' ? '102' : '101',
      trade_amount: numericAmount.toFixed(2),
      order_date: now,
      goods_name: 'Paper Boat Recharge',
    };

    payload.sign = makeSign(payload, PAY_KEY);
    payload.sign_type = 'MD5';

    // Store pending recharge order keyed by mchOrderNo so webhook can credit the exact user
    try {
      await fetch(`${DB_URL}/recharges/${encodeURIComponent(mchOrderNo)}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: mchOrderNo,
          phone: String(phone || userId || ''),
          amount: numericAmount,
          gateway: gateway || 'watchpay',
          status: 'Pending',
          createdAt: now,
        }),
      });
    } catch (_) {}

    const formBody = new URLSearchParams(payload).toString();
    const apiRes = await fetch(`${WATCHPAY_DOMAIN}/pay/web`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody,
    });

    const data = await apiRes.json();
    return res.status(200).json({ ...data, orderId: mchOrderNo });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
