import type { Response } from 'express';

const listenersByRestaurant = new Map<string, Set<Response>>();

export function addRestaurantListener(restaurantId: string, res: Response): () => void {
  let set = listenersByRestaurant.get(restaurantId);
  if (!set) {
    set = new Set();
    listenersByRestaurant.set(restaurantId, set);
  }
  set.add(res);
  return () => {
    const current = listenersByRestaurant.get(restaurantId);
    if (current) {
      current.delete(res);
      if (current.size === 0) {
        listenersByRestaurant.delete(restaurantId);
      }
    }
  };
}

export function broadcastRestaurantEvent(
  restaurantId: string,
  event: string,
  payload: Record<string, unknown>,
): void {
  const set = listenersByRestaurant.get(restaurantId);
  if (!set || set.size === 0) return;
  const serialized = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    try {
      res.write(serialized);
    } catch {
      set.delete(res);
    }
  }
}
