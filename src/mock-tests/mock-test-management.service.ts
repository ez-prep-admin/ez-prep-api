import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';
import { MockTest, MockTestDocument } from './schemas/mock-test.schema';
import {
  MockTestAttempt,
  MockTestAttemptDocument,
} from '../mock-test-attempts/schemas/mock-test-attempt.schema';
import { Product, ProductDocument } from '../products/schemas/product.schema';
import {
  Entitlement,
  EntitlementDocument,
} from '../entitlements/schemas/entitlement.schema';
import { Order, OrderDocument } from '../orders/schemas/order.schema';
import { EntitlementScopeType } from '../common/enums/entitlement-scope-type.enum';
import { OrderStatus } from '../common/enums/order-status.enum';
import {
  PaperType,
  TOPIC_WISE_PAPER_MATCH,
} from '../common/enums/paper-type.enum';
import { updatedByFields } from '../common/types/to-actor-object-id';

export const DELETE_BLOCKED_REASONS = {
  ATTEMPTS: "Can't be deleted, users have attempts",
  PURCHASE: "Can't be deleted, users have purchased access to it",
  PRODUCT: "Can't be deleted, it's part of a product",
} as const;

/** Orders that have granted access, or still can. */
const BLOCKING_ORDER_STATUSES = [
  OrderStatus.CREATED,
  OrderStatus.PENDING_PAYMENT,
  OrderStatus.PAID,
  OrderStatus.REFUNDED,
];

/**
 * The only changes allowed to a published mock test: rename and soft delete.
 * Shared by topic-wise, sprint and full mock papers.
 */
@Injectable()
export class MockTestManagementService {
  constructor(
    @InjectModel(MockTest.name)
    private readonly mockTestModel: Model<MockTestDocument>,
    @InjectModel(MockTestAttempt.name)
    private readonly attemptModel: Model<MockTestAttemptDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(Entitlement.name)
    private readonly entitlementModel: Model<EntitlementDocument>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
  ) {}

  /** Why each test cannot be deleted. Tests absent from the map can be. */
  async getDeleteBlockers(ids: string[]): Promise<Map<string, string>> {
    const blockers = new Map<string, string>();
    if (!ids.length) {
      return blockers;
    }

    const objectIds = ids.map(id => new Types.ObjectId(id));
    const scopeType = EntitlementScopeType.MOCK_TEST;
    const grantOf = (scopeIds: Array<Types.ObjectId | string>) => ({
      $elemMatch: { scopeType, scopeId: { $in: scopeIds } },
    });

    const [attempted, entitled, ordered, inGrants, inPublishedGrants] =
      await Promise.all([
        this.attemptModel.distinct('mockTest', {
          mockTest: { $in: objectIds },
        }),
        this.entitlementModel.distinct('scopeId', {
          scopeType,
          scopeId: { $in: objectIds },
        }),
        this.orderModel.distinct('items.grants.scopeId', {
          status: { $in: BLOCKING_ORDER_STATUSES },
          'items.grants': grantOf(ids),
        }),
        this.productModel.distinct('grants.scopeId', {
          isDeleted: { $ne: true },
          grants: grantOf(objectIds),
        }),
        this.productModel.distinct('publishedGrants.scopeId', {
          isDeleted: { $ne: true },
          publishedGrants: grantOf(objectIds),
        }),
      ]);

    // Lowest priority first, so the most important reason wins.
    const found: Array<[unknown[], string]> = [
      [[...inGrants, ...inPublishedGrants], DELETE_BLOCKED_REASONS.PRODUCT],
      [[...entitled, ...ordered], DELETE_BLOCKED_REASONS.PURCHASE],
      [attempted, DELETE_BLOCKED_REASONS.ATTEMPTS],
    ];
    const requested = new Set(ids);
    for (const [matches, reason] of found) {
      for (const match of matches) {
        const id = String(match);
        if (requested.has(id)) {
          blockers.set(id, reason);
        }
      }
    }
    return blockers;
  }

  /** Adds `canDelete` / `deleteBlockedReason` to admin list rows. */
  async addDeleteFlags(
    rows: Array<{
      id: string;
      canDelete?: boolean;
      deleteBlockedReason?: string;
    }>,
  ): Promise<void> {
    const blockers = await this.getDeleteBlockers(rows.map(row => row.id));
    for (const row of rows) {
      const reason = blockers.get(row.id);
      row.canDelete = !reason;
      row.deleteBlockedReason = reason;
    }
  }

  async rename(
    paperType: PaperType,
    id: string,
    title: string,
    actorUserId?: string,
  ): Promise<{ id: string; title: string }> {
    const test = await this.mockTestModel
      .findOneAndUpdate(
        this.paperFilter(paperType, id),
        { $set: { title, ...updatedByFields(actorUserId) } },
        { new: true },
      )
      .exec();

    if (!test) {
      throw new NotFoundException(`Mock test with ID "${id}" not found`);
    }
    return { id, title: test.title };
  }

  async softDelete(
    paperType: PaperType,
    id: string,
    actorUserId?: string,
  ): Promise<void> {
    const filter = this.paperFilter(paperType, id);
    if (!(await this.mockTestModel.findOne(filter).exec())) {
      throw new NotFoundException(`Mock test with ID "${id}" not found`);
    }
    await this.assertDeletable(id);

    const previous = await this.mockTestModel
      .findOneAndUpdate(
        filter,
        {
          $set: {
            isDeleted: true,
            isActive: false,
            ...updatedByFields(actorUserId),
          },
        },
        { new: false },
      )
      .exec();
    if (!previous) {
      throw new NotFoundException(`Mock test with ID "${id}" not found`);
    }

    // An attempt or purchase may have landed between the check and the delete.
    try {
      await this.assertDeletable(id);
    } catch (error) {
      await this.mockTestModel.updateOne(
        { _id: id },
        { $set: { isDeleted: false, isActive: previous.isActive } },
      );
      throw error;
    }
  }

  private async assertDeletable(id: string): Promise<void> {
    const reason = (await this.getDeleteBlockers([id])).get(id);
    if (reason) {
      throw new ConflictException({
        message: reason,
        details: { code: 'MOCK_TEST_IN_USE' },
      });
    }
  }

  private paperFilter(
    paperType: PaperType,
    id: string,
  ): FilterQuery<MockTestDocument> {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Invalid mock test ID');
    }
    return {
      _id: id,
      isDeleted: { $ne: true },
      ...(paperType === PaperType.TOPIC_WISE
        ? TOPIC_WISE_PAPER_MATCH
        : { paperType }),
    };
  }
}
