export class OwnershipError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 404) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Verifies that a wallet exists and belongs to the authenticated user.
 */
export async function verifyUserWallet(
  client: any,
  walletId: number,
  userId: number,
  label = 'Dompet'
) {
  if (!Number.isInteger(walletId) || walletId <= 0) {
    throw new OwnershipError(`${label} tidak valid`, 400);
  }
  const wallet = await client.wallet.findFirst({
    where: { id: walletId, userId },
  });
  if (!wallet) {
    throw new OwnershipError(`${label} tidak ditemukan atau tidak valid`, 404);
  }
  return wallet;
}

/**
 * Verifies that a category exists and belongs to the user or is a system default (userId: null).
 */
export async function verifyUserCategory(
  client: any,
  categoryId: number,
  userId: number
) {
  if (!Number.isInteger(categoryId) || categoryId <= 0) {
    throw new OwnershipError('Kategori tidak valid', 400);
  }
  const category = await client.category.findFirst({
    where: {
      id: categoryId,
      OR: [{ userId }, { userId: null }],
    },
  });
  if (!category) {
    throw new OwnershipError('Kategori tidak ditemukan atau tidak valid', 404);
  }
  return category;
}
