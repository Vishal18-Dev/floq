import { it, expect, vi } from 'vitest';
import { seedDatabase } from '../src/db/seed';
import { queryOne } from '../src/db';
import { auditLogger } from '../src/services/auditLogger';
import { orderEngine } from '../src/services/orderEngine';

// pg-mem has no connection limit, so this checks the cause: a sale that waits
// for a second connection fails once 20 sales hold one each.
it('a sale writes its log entry on its own database connection', async () => {
  await seedDatabase();
  const log = vi.spyOn(auditLogger, 'log');
  const order = await orderEngine.createOrder({
    storeId: 'store_nila_03',
    source: 'STAFF_POS',
    immediatePayment: true,
    paymentMethod: 'CASH',
    items: [{ packId: 'nprod_vco_0', sellUnit: 'UNIT', quantity: 1 }] as any,
  });
  expect(log.mock.calls[0][0].client).toBeDefined();
  log.mockRestore();
  expect(await queryOne("SELECT id FROM audit_logs WHERE entity_id = $1 AND action = 'ORDER_CREATED'", [order.id])).toBeTruthy();
});
