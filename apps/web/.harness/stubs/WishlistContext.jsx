import React from 'react';
export function WishlistProvider({ children }) { return <>{children}</>; }
export function useWishlist() { return { ids: new Set(), count: 0, isSaved: () => false, toggle: async () => {} }; }
