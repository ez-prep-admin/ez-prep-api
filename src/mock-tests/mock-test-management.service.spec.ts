import { ConflictException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import {
  DELETE_BLOCKED_REASONS,
  MockTestManagementService,
} from './mock-test-management.service';
import { PaperType } from '../common/enums/paper-type.enum';

const ID = '507f1f77bcf86cd799439011';
const OTHER = '507f1f77bcf86cd799439012';

const query = (value: unknown) => ({
  exec: jest.fn().mockResolvedValue(value),
});

describe('MockTestManagementService', () => {
  const mockTestModel = {
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(),
  };
  const attemptModel = { distinct: jest.fn() };
  const productModel = { distinct: jest.fn() };
  const entitlementModel = { distinct: jest.fn() };
  const orderModel = { distinct: jest.fn() };
  const service = new MockTestManagementService(
    mockTestModel as any,
    attemptModel as any,
    productModel as any,
    entitlementModel as any,
    orderModel as any,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    for (const model of [
      attemptModel,
      productModel,
      entitlementModel,
      orderModel,
    ]) {
      model.distinct.mockResolvedValue([]);
    }
    mockTestModel.findOne.mockReturnValue(query({ _id: ID }));
    mockTestModel.findOneAndUpdate.mockReturnValue(query({ isActive: true }));
  });

  it.each([
    ['attempt', attemptModel, DELETE_BLOCKED_REASONS.ATTEMPTS],
    ['entitlement', entitlementModel, DELETE_BLOCKED_REASONS.PURCHASE],
    ['order', orderModel, DELETE_BLOCKED_REASONS.PURCHASE],
    ['product', productModel, DELETE_BLOCKED_REASONS.PRODUCT],
  ])('blocks a test that has an %s', async (_name, model, reason) => {
    model.distinct.mockResolvedValue([new Types.ObjectId(ID)]);

    await expect(service.getDeleteBlockers([ID])).resolves.toEqual(
      new Map([[ID, reason]]),
    );
  });

  it('reports attempts ahead of other reasons', async () => {
    attemptModel.distinct.mockResolvedValue([ID]);
    productModel.distinct.mockResolvedValue([ID]);
    const rows: Array<{
      id: string;
      canDelete?: boolean;
      deleteBlockedReason?: string;
    }> = [{ id: ID }, { id: OTHER }];

    await service.addDeleteFlags(rows);

    expect(rows).toEqual([
      {
        id: ID,
        canDelete: false,
        deleteBlockedReason: DELETE_BLOCKED_REASONS.ATTEMPTS,
      },
      { id: OTHER, canDelete: true, deleteBlockedReason: undefined },
    ]);
  });

  it('soft-deletes an unused test of the requested type', async () => {
    await service.softDelete(PaperType.SPRINT, ID);

    expect(mockTestModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: ID, isDeleted: { $ne: true }, paperType: PaperType.SPRINT },
      { $set: { isDeleted: true, isActive: false } },
      { new: false },
    );
    expect(mockTestModel.updateOne).not.toHaveBeenCalled();
  });

  it('refuses to delete an attempted test', async () => {
    attemptModel.distinct.mockResolvedValue([ID]);

    await expect(service.softDelete(PaperType.FULL_EXAM, ID)).rejects.toThrow(
      ConflictException,
    );
    expect(mockTestModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('restores the test if an attempt lands during the delete', async () => {
    attemptModel.distinct.mockResolvedValueOnce([]).mockResolvedValue([ID]);

    await expect(service.softDelete(PaperType.SPRINT, ID)).rejects.toThrow(
      ConflictException,
    );
    expect(mockTestModel.updateOne).toHaveBeenCalledWith(
      { _id: ID },
      { $set: { isDeleted: false, isActive: true } },
    );
  });

  it('renames only the title', async () => {
    mockTestModel.findOneAndUpdate.mockReturnValue(query({ title: 'New' }));

    await expect(service.rename(PaperType.SPRINT, ID, 'New')).resolves.toEqual({
      id: ID,
      title: 'New',
    });
    expect(mockTestModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: ID, isDeleted: { $ne: true }, paperType: PaperType.SPRINT },
      { $set: { title: 'New' } },
      { new: true },
    );
  });

  it('404s when renaming a missing test', async () => {
    mockTestModel.findOneAndUpdate.mockReturnValue(query(null));

    await expect(service.rename(PaperType.SPRINT, ID, 'New')).rejects.toThrow(
      NotFoundException,
    );
  });
});
