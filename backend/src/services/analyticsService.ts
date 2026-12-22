import { query, queryOne } from '../db';
import { businessDate, businessDayRange, businessHour } from '@floq/utils';
import { DailySalesSummary, HourlyMetric, TopProductMetric } from '@floq/types';
import { getProfit } from './profitService';

export class AnalyticsService {
  public async getDailySummary(storeId: string, dateStr?: string): Promise<DailySalesSummary> {
    const date = dateStr || businessDate();

    const { start: startOfDay, end: endOfDay } = businessDayRange(date);

    // 1. Basic counts & totals for non-cancelled orders today
    const summaryRow = await queryOne(
      `SELECT
         COUNT(*) as total_orders,
         COALESCE(SUM(total), 0) as total_revenue
       FROM orders
       WHERE store_id = $1
         AND created_at >= $2
         AND created_at <= $3
         AND status != 'CANCELLED'`,
      [storeId, startOfDay, endOfDay]
    );

    const totalOrders = Number(summaryRow?.total_orders || 0);
    const totalRevenue = Number(summaryRow?.total_revenue || 0);
    const averageOrderValue = totalOrders > 0 ? totalRevenue / totalOrders : 0;

    // 2. Payment breakdowns
    const paymentRows = await query(
      `SELECT
         p.method,
         COALESCE(SUM(p.amount), 0) as method_total
       FROM payments p
       JOIN orders o ON p.order_id = o.id
       WHERE o.store_id = $1
         AND p.created_at >= $2
         AND p.created_at <= $3
         AND p.status = 'SUCCESS'
         AND o.status != 'CANCELLED'
       GROUP BY p.method`,
      [storeId, startOfDay, endOfDay]
    );

    let upiRevenue = 0;
    let cashRevenue = 0;
    let otherRevenue = 0;

    for (const r of paymentRows) {
      const amt = Number(r.method_total);
      if (r.method === 'UPI') upiRevenue = amt;
      else if (r.method === 'CASH') cashRevenue = amt;
      else otherRevenue += amt;
    }

    // 2b. Retail: credit booked today, gross profit, and dues collected today.
    const creditRow = await queryOne(
      `SELECT COALESCE(SUM(total), 0) as credit_total
       FROM orders
       WHERE store_id = $1 AND created_at >= $2 AND created_at <= $3
         AND status != 'CANCELLED' AND pay_method = 'CREDIT'`,
      [storeId, startOfDay, endOfDay]
    );
    const creditRevenue = Number(creditRow?.credit_total || 0);

    const { profit, missing } = await getProfit(storeId, startOfDay, new Date(Date.parse(endOfDay) + 1).toISOString());

    const collectedRow = await queryOne(
      `SELECT COALESCE(SUM(-amount), 0) as collected
       FROM dues_entries
       WHERE store_id = $1 AND kind = 'PAYMENT' AND business_date = $2`,
      [storeId, date]
    );
    const duesCollected = Number(collectedRow?.collected || 0);

    // 3. Top products. Shops that sell packs and loose goods rank by money, because
    // grams and pieces can't be compared; food ranks by how many were sold.
    const store = await queryOne('SELECT mode FROM stores WHERE id = $1', [storeId]);
    const rankBy = store?.mode === 'RETAIL' ? 'revenue' : 'quantity';
    const topProductsRows = await query(
      `SELECT
         oi.product_id,
         oi.product_name_snapshot as name,
         SUM(oi.quantity) as quantity,
         SUM(oi.subtotal) as revenue
       FROM order_items oi
       JOIN orders o ON oi.order_id = o.id
       WHERE o.store_id = $1
         AND o.created_at >= $2
         AND o.created_at <= $3
         AND o.status != 'CANCELLED'
       GROUP BY oi.product_id, oi.product_name_snapshot
       ORDER BY ${rankBy} DESC
       LIMIT 5`,
      [storeId, startOfDay, endOfDay]
    );

    const topProducts: TopProductMetric[] = topProductsRows.map((r) => ({
      productId: r.product_id,
      name: r.name,
      quantity: Number(r.quantity),
      revenue: Number(r.revenue),
    }));

    // 4. Hourly Distribution & Peak Hour
    const orderTimes = await query(
      `SELECT created_at, total FROM orders
       WHERE store_id = $1
         AND created_at >= $2
         AND created_at <= $3
         AND status != 'CANCELLED'`,
      [storeId, startOfDay, endOfDay]
    );

    const hourlyMap: Record<number, { count: number; revenue: number }> = {};
    for (let h = 0; h < 24; h++) {
      hourlyMap[h] = { count: 0, revenue: 0 };
    }

    for (const ot of orderTimes) {
      const h = businessHour(new Date(ot.created_at).toISOString());
      if (hourlyMap[h]) {
        hourlyMap[h].count += 1;
        hourlyMap[h].revenue += Number(ot.total);
      }
    }

    let peakHour: number | null = null;
    let maxOrdersInHour = 0;
    const hourlyDistribution: HourlyMetric[] = [];

    for (let h = 0; h < 24; h++) {
      hourlyDistribution.push({
        hour: h,
        orderCount: hourlyMap[h].count,
        revenue: hourlyMap[h].revenue,
      });
      if (hourlyMap[h].count > maxOrdersInHour) {
        maxOrdersInHour = hourlyMap[h].count;
        peakHour = h;
      }
    }

    // 5. Average Preparation Time
    const prepTimes = await query(
      `SELECT created_at, ready_at FROM orders
       WHERE store_id = $1
         AND created_at >= $2
         AND created_at <= $3
         AND ready_at IS NOT NULL
         AND status != 'CANCELLED'`,
      [storeId, startOfDay, endOfDay]
    );

    let totalPrepMinutes = 0;
    for (const pt of prepTimes) {
      const start = new Date(pt.created_at).getTime();
      const ready = new Date(pt.ready_at).getTime();
      totalPrepMinutes += Math.max(0, Math.round((ready - start) / (1000 * 60)));
    }
    const averagePreparationMinutes = prepTimes.length > 0 ? Math.round(totalPrepMinutes / prepTimes.length) : 4;

    // 6. Delayed orders count
    const storeSettings = await queryOne('SELECT typical_prep_time_minutes FROM store_settings WHERE store_id = $1', [storeId]);
    const typicalPrepMinutes = storeSettings?.typical_prep_time_minutes || 6;

    let delayedOrdersCount = 0;
    const allActiveOrders = await query(
      `SELECT created_at, preparing_at FROM orders
       WHERE store_id = $1
         AND created_at >= $2
         AND created_at <= $3
         AND status IN ('NEW', 'ACCEPTED', 'PREPARING')`,
      [storeId, startOfDay, endOfDay]
    );

    for (const ao of allActiveOrders) {
      const start = new Date(ao.preparing_at || ao.created_at).getTime();
      const elapsed = Math.floor((Date.now() - start) / (1000 * 60));
      if (elapsed >= typicalPrepMinutes) {
        delayedOrdersCount++;
      }
    }

    return {
      date,
      revenue: totalRevenue,
      orders: totalOrders,
      averageOrderValue,
      upiRevenue,
      cashRevenue,
      otherRevenue,
      creditRevenue,
      grossProfit: profit ?? undefined,
      itemsWithoutCost: missing.length,
      duesCollected,
      topProducts,
      peakHour,
      hourlyDistribution,
      averagePreparationMinutes,
      delayedOrdersCount,
    };
  }
}

export const analyticsService = new AnalyticsService();
