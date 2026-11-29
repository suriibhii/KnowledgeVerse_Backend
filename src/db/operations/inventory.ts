import {
    db,
    supabase,
    canUseSupabase,
    canUseDrizzle,
    recordSupabaseSuccess,
    recordSupabaseFailure,
    recordDrizzleSuccess,
    recordDrizzleFailure,
    withTimeout
} from './shared.js';
import { user_inventory } from '../../data/model/inventory.js';
import { shop } from '../../data/model/shop.js';
import { eq, and } from 'drizzle-orm';

const DEFAULT_INVENTORY_ITEMS = [
    {
        id: 'inv-armor-1',
        item_id: 'item-armor-1',
        item_name: 'Apprentice Robes',
        slot_type: 'armor',
        quantity: 1,
        is_equipped: true,
        asset_url: 'assets/paper_ui/equipment/armor_1.png',
        rarity: 'Common'
    },
    {
        id: 'inv-weapon-1',
        item_id: 'item-weapon-1',
        item_name: 'Novice Wand',
        slot_type: 'weapon',
        quantity: 1,
        is_equipped: true,
        asset_url: 'assets/paper_ui/equipment/weapon_1.png',
        rarity: 'Common'
    },
    {
        id: 'inv-potion-1',
        item_id: 'item-potion-1',
        item_name: 'Elixir of Focus',
        slot_type: 'consumable',
        quantity: 3,
        is_equipped: false,
        asset_url: 'assets/paper_ui/equipment/potion_1.png',
        rarity: 'Rare'
    },
    {
        id: 'inv-relic-1',
        item_id: 'item-relic-1',
        item_name: 'Amulet of Insight',
        slot_type: 'relic',
        quantity: 1,
        is_equipped: false,
        asset_url: 'assets/paper_ui/equipment/accessory_1.png',
        rarity: 'Epic'
    }
];

// In-memory inventory store for local / offline resilience
const userInventoryStore = new Map<string, any[]>([
    ['demo-user-123', DEFAULT_INVENTORY_ITEMS.map(i => ({ ...i }))],
]);

function getOrCreateUserInventory(userId: string): any[] {
    if (!userInventoryStore.has(userId)) {
        userInventoryStore.set(userId, DEFAULT_INVENTORY_ITEMS.map(i => ({ ...i })));
    }
    return userInventoryStore.get(userId)!;
}

export async function getUserInventory(userId: string): Promise<any[]> {
    // 1. Try Supabase embedded join
    if (canUseSupabase()) {
        try {
            const { data, error } = await withTimeout(
                supabase
                    .from('user_inventory')
                    .select(`
                        id,
                        item_id,
                        quantity,
                        is_equipped,
                        shop:item_id (
                            id,
                            slot_type,
                            asset_url,
                            rarity
                        )
                    `)
                    .eq('user_id', userId),
                1500
            );

            if (!error && data && data.length > 0) {
                recordSupabaseSuccess();
                return data.map((item: any) => ({
                    id: item.id,
                    item_id: item.item_id,
                    item_name: item.shop?.slot_type || 'Item',
                    slot_type: item.shop?.slot_type || 'gear',
                    quantity: item.quantity,
                    is_equipped: item.is_equipped,
                    asset_url: item.shop?.asset_url || 'assets/paper_ui/equipment/armor_1.png',
                    rarity: item.shop?.rarity || 'Common',
                }));
            }
        } catch (e: any) {
            recordSupabaseFailure(e);
        }
    }

    // 2. Try Drizzle direct SQL
    if (canUseDrizzle()) {
        try {
            const result = await withTimeout(
                db.select({
                    id: user_inventory.id,
                    item_id: shop.id,
                    item_name: shop.slot_type,
                    slot_type: shop.slot_type,
                    quantity: user_inventory.quantity,
                    is_equipped: user_inventory.is_equipped,
                    asset_url: shop.asset_url,
                    rarity: shop.rarity,
                })
                .from(user_inventory)
                .innerJoin(shop, eq(user_inventory.item_id, shop.id))
                .where(eq(user_inventory.user_id, userId)),
                1500
            );
            if (result && result.length > 0) {
                recordDrizzleSuccess();
                return result;
            }
        } catch (e: any) {
            recordDrizzleFailure(e);
        }
    }

    // 3. Fallback to in-memory store
    return getOrCreateUserInventory(userId);
}

export async function equipInventoryItem(userId: string, itemId: string): Promise<boolean> {
    const inv = getOrCreateUserInventory(userId);
    const item = inv.find(i => i.id === itemId || i.item_id === itemId);
    if (!item) return false;

    // Unequip others in same slot
    if (item.slot_type) {
        inv.forEach(i => {
            if (i.slot_type === item.slot_type) {
                i.is_equipped = false;
            }
        });
    }
    item.is_equipped = true;

    // Attempt DB sync
    if (canUseDrizzle()) {
        try {
            if (item.slot_type) {
                await withTimeout(
                    db.update(user_inventory)
                        .set({ is_equipped: false })
                        .where(and(eq(user_inventory.user_id, userId), eq(user_inventory.is_equipped, true))),
                    1500
                );
            }
            await withTimeout(
                db.update(user_inventory)
                    .set({ is_equipped: true })
                    .where(eq(user_inventory.id, item.id)),
                1500
            );
            recordDrizzleSuccess();
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return true;
}

export async function consumeInventoryItem(userId: string, itemId: string): Promise<boolean> {
    const inv = getOrCreateUserInventory(userId);
    const index = inv.findIndex(i => i.id === itemId || i.item_id === itemId);
    if (index === -1) return false;

    const item = inv[index];
    if (item.quantity && item.quantity > 1) {
        item.quantity -= 1;
    } else {
        inv.splice(index, 1);
    }

    if (canUseDrizzle()) {
        try {
            if (item.quantity && item.quantity > 0) {
                await withTimeout(
                    db.update(user_inventory)
                        .set({ quantity: item.quantity })
                        .where(eq(user_inventory.id, item.id)),
                    1500
                );
            } else {
                await withTimeout(
                    db.delete(user_inventory).where(eq(user_inventory.id, item.id)),
                    1500
                );
            }
            recordDrizzleSuccess();
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return true;
}

export async function addInventoryItem(userId: string, shopItem: any): Promise<any> {
    const inv = getOrCreateUserInventory(userId);
    const existing = inv.find(i => i.item_id === shopItem.id);
    if (existing) {
        existing.quantity = (existing.quantity || 1) + 1;
        return existing;
    }

    const newItem = {
        id: `inv-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        item_id: shopItem.id,
        item_name: shopItem.name || shopItem.slot_type || 'Item',
        slot_type: shopItem.slot_type || shopItem.slotType || (shopItem.category?.toLowerCase() === 'potions' ? 'consumable' : 'gear'),
        quantity: 1,
        is_equipped: false,
        asset_url: shopItem.asset_url || shopItem.assetUrl || 'assets/paper_ui/equipment/armor_1.png',
        rarity: shopItem.rarity || 'Common'
    };

    inv.push(newItem);

    if (canUseDrizzle()) {
        try {
            await withTimeout(
                db.insert(user_inventory).values({
                    id: newItem.id,
                    user_id: userId,
                    item_id: shopItem.id,
                    quantity: 1,
                    is_equipped: false
                }),
                1500
            );
            recordDrizzleSuccess();
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return newItem;
}
