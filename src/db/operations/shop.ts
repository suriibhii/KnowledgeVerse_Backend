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
import { shop } from '../../data/model/shop.js';
import { user } from '../../data/model/user.js';
import { eq } from 'drizzle-orm';
import { addInventoryItem } from './inventory.js';

const SEED_SHOP_ITEMS = [
    { id: 'item-armor-1', name: 'Apprentice Robes', description: 'Woven with faint starlight for fledgling scholars.', category: 'ARMOR', price: 100, currency_type: 'COINS', slot_type: 'armor', asset_url: 'assets/paper_ui/equipment/armor_1.png', rarity: 'Common' },
    { id: 'item-armor-2', name: 'Arcane Mantle', description: 'Infused with defensive glyphs.', category: 'ARMOR', price: 350, currency_type: 'COINS', slot_type: 'armor', asset_url: 'assets/paper_ui/equipment/armor_2.png', rarity: 'Rare' },
    { id: 'item-weapon-1', name: 'Novice Wand', description: 'Channels basic spells and focused energy.', category: 'WEAPONS', price: 150, currency_type: 'COINS', slot_type: 'weapon', asset_url: 'assets/paper_ui/equipment/weapon_1.png', rarity: 'Common' },
    { id: 'item-weapon-2', name: 'Runic Staff', description: 'Amplifies quiz score bonuses.', category: 'WEAPONS', price: 500, currency_type: 'COINS', slot_type: 'weapon', asset_url: 'assets/paper_ui/equipment/weapon_2.png', rarity: 'Epic' },
    { id: 'item-potion-1', name: 'Elixir of Focus', description: 'Restores 50 Energy instantly.', category: 'POTIONS', price: 25, currency_type: 'GEMS', slot_type: 'potion', asset_url: 'assets/paper_ui/equipment/potion_1.png', rarity: 'Rare' },
    { id: 'item-potion-2', name: 'Wisdom Draught', description: 'Double XP on the next 3 quiz trials.', category: 'POTIONS', price: 50, currency_type: 'GEMS', slot_type: 'potion', asset_url: 'assets/paper_ui/equipment/potion_2.png', rarity: 'Epic' },
];

function formatShopItem(row: any) {
  return {
    id: row.id,
    name: row.name || 'Mystery Item',
    category: row.category || 'EQUIPMENT',
    rarity: row.rarity || 'COMMON',
    rarity_color: row.rarity_color || '#82C0A0',
    rarityColor: row.rarity_color || '#82C0A0',
    asset_url: row.asset_url || 'assets/images/pixel_robe.jpg',
    assetUrl: row.asset_url || 'assets/images/pixel_robe.jpg',
    description: row.description || '',
    perk_text: row.perk_text || '',
    perkText: row.perk_text || '',
    price: typeof row.price === 'number' ? row.price : parseInt(row.price || '0', 10),
    currency_type: row.currency_type || 'COINS',
    currencyType: row.currency_type || 'COINS',
    tag_text: row.tag_text || '',
    tagText: row.tag_text || '',
    slot_type: row.slot_type || 'gear',
    slotType: row.slot_type || 'gear',
  };
}

export async function getShopCatalog(category?: string): Promise<any[]> {
    // 1. Try Supabase JS client
    if (canUseSupabase()) {
        try {
            let query = supabase.from('shop').select('*');
            if (category && category !== 'ALL') {
                query = query.ilike('category', category);
            }
            const { data, error } = await withTimeout(query, 1500);
            if (!error && data && data.length > 0) {
                recordSupabaseSuccess();
                return data.map(formatShopItem);
            }
        } catch (e: any) {
            recordSupabaseFailure(e);
        }
    }

    // 2. Try Drizzle
    if (canUseDrizzle()) {
        try {
            let query = db.select().from(shop);
            if (category && category !== 'ALL') {
                query = query.where(eq(shop.category, category)) as any;
            }
            const result = await withTimeout(query, 1500);
            if (result && result.length > 0) {
                recordDrizzleSuccess();
                return result.map(formatShopItem);
            }
        } catch (e: any) {
            recordDrizzleFailure(e);
        }
    }

    // 3. Fallback to seed shop items
    let fallback = SEED_SHOP_ITEMS;
    if (category && category !== 'ALL') {
        fallback = SEED_SHOP_ITEMS.filter(i => i.category.toUpperCase() === category.toUpperCase());
    }
    return fallback.map(formatShopItem);
}

export async function purchaseShopItem(userId: string, itemId: string): Promise<any> {
    const catalog = await getShopCatalog();
    const targetItem = catalog.find(i => i.id === itemId);
    if (!targetItem) throw new Error('Item not found');

    let buyer: any = null;
    if (canUseSupabase()) {
        try {
            const { data } = await withTimeout(
                supabase.from('user').select('*').eq('id', userId).limit(1),
                1500
            );
            if (data && data.length > 0) {
                buyer = data[0];
                recordSupabaseSuccess();
            }
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (!buyer && canUseDrizzle()) {
        try {
            const [b] = await withTimeout(
                db.select().from(user).where(eq(user.id, userId)).limit(1),
                1500
            );
            if (b) {
                buyer = b;
                recordDrizzleSuccess();
            }
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    if (!buyer) {
        buyer = { id: userId, coins: 1000, gems: 50 };
    }

    if (targetItem.currency_type === 'COINS' && (buyer.coins ?? 0) < targetItem.price) {
      throw new Error('Not enough coins');
    }
    if (targetItem.currency_type === 'GEMS' && (buyer.gems ?? 0) < targetItem.price) {
      throw new Error('Not enough gems');
    }

    const updatedUser = { ...buyer };
    if (targetItem.currency_type === 'COINS') updatedUser.coins = (updatedUser.coins ?? 0) - targetItem.price;
    if (targetItem.currency_type === 'GEMS') updatedUser.gems = (updatedUser.gems ?? 0) - targetItem.price;

    // Add item to inventory
    await addInventoryItem(userId, targetItem);

    if (canUseSupabase()) {
        try {
            await withTimeout(
                supabase.from('user')
                    .update({ coins: updatedUser.coins, gems: updatedUser.gems })
                    .eq('id', buyer.id),
                1500
            );
            recordSupabaseSuccess();
        } catch (e) {
            recordSupabaseFailure(e);
        }
    }

    if (canUseDrizzle()) {
        try {
            const [updatedProfile] = await withTimeout(
                db.update(user)
                    .set({ coins: updatedUser.coins, gems: updatedUser.gems })
                    .where(eq(user.id, buyer.id))
                    .returning(),
                1500
            );
            recordDrizzleSuccess();
            const prof = updatedProfile || updatedUser;
            return {
                success: true,
                purchasedItem: targetItem,
                updatedProfile: prof,
                item: targetItem,
                profile: prof
            };
        } catch (e) {
            recordDrizzleFailure(e);
        }
    }

    return {
        success: true,
        purchasedItem: targetItem,
        updatedProfile: updatedUser,
        item: targetItem,
        profile: updatedUser
    };
}
