CREATE TABLE "account_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"amount_centavos" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"entity_type" varchar(20) NOT NULL,
	"action" varchar(20) NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" varchar(60) NOT NULL,
	"type" varchar(12) NOT NULL,
	CONSTRAINT "categories_owner_id" UNIQUE("user_id","id"),
	CONSTRAINT "category_type" CHECK ("categories"."type" IN ('income','expense'))
);
--> statement-breakpoint
CREATE TABLE "transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"type" varchar(20) NOT NULL,
	"description" varchar(160) NOT NULL,
	"effective_date" date NOT NULL,
	"amount_centavos" bigint NOT NULL,
	"fee_centavos" bigint DEFAULT 0 NOT NULL,
	"account_id" uuid NOT NULL,
	"counter_account_id" uuid,
	"category_id" uuid,
	"refund_of_id" uuid,
	"expense_centavos" bigint NOT NULL,
	"income_centavos" bigint NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"client_request_id" uuid NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	CONSTRAINT "transactions_owner_id" UNIQUE("user_id","id"),
	CONSTRAINT "transaction_amount" CHECK ("transactions"."amount_centavos" > 0 AND "transactions"."amount_centavos" + "transactions"."fee_centavos" <= 9000000000000 AND "transactions"."fee_centavos" >= 0),
	CONSTRAINT "transaction_type" CHECK ("transactions"."type" IN ('income','expense','refund','transfer','loan_received','loan_repayment'))
);
--> statement-breakpoint
CREATE TABLE "weekly_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"week_start" date NOT NULL,
	"limit_centavos" bigint NOT NULL,
	CONSTRAINT "budget_limit" CHECK ("weekly_budgets"."limit_centavos" BETWEEN 0 AND 9000000000000)
);
--> statement-breakpoint
ALTER TABLE "account_movements" ADD CONSTRAINT "account_movements_user_id_transaction_id_transactions_user_id_id_fk" FOREIGN KEY ("user_id","transaction_id") REFERENCES "public"."transactions"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_movements" ADD CONSTRAINT "account_movements_user_id_account_id_accounts_user_id_id_fk" FOREIGN KEY ("user_id","account_id") REFERENCES "public"."accounts"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_entries" ADD CONSTRAINT "audit_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_account_id_accounts_user_id_id_fk" FOREIGN KEY ("user_id","account_id") REFERENCES "public"."accounts"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_counter_account_id_accounts_user_id_id_fk" FOREIGN KEY ("user_id","counter_account_id") REFERENCES "public"."accounts"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_category_id_categories_user_id_id_fk" FOREIGN KEY ("user_id","category_id") REFERENCES "public"."categories"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_refund_of_id_transactions_user_id_id_fk" FOREIGN KEY ("user_id","refund_of_id") REFERENCES "public"."transactions"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_budgets" ADD CONSTRAINT "weekly_budgets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "movement_transaction_account" ON "account_movements" USING btree ("user_id","transaction_id","account_id");--> statement-breakpoint
CREATE INDEX "movements_owner_account" ON "account_movements" USING btree ("user_id","account_id");--> statement-breakpoint
CREATE INDEX "audit_owner_entity" ON "audit_entries" USING btree ("user_id","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_owner_name" ON "categories" USING btree ("user_id",lower("name"),"type");--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_request" ON "transactions" USING btree ("user_id","client_request_id");--> statement-breakpoint
CREATE INDEX "transactions_owner_date" ON "transactions" USING btree ("user_id","effective_date");--> statement-breakpoint
CREATE UNIQUE INDEX "weekly_budget_owner_week" ON "weekly_budgets" USING btree ("user_id","week_start");
--> statement-breakpoint
INSERT INTO "categories" ("user_id", "name", "type")
SELECT u.id, c.name, c.type FROM "users" u CROSS JOIN (VALUES
  ('Salary', 'income'), ('Other income', 'income'), ('Food & dining', 'expense'),
  ('Transport', 'expense'), ('Bills', 'expense'), ('Shopping', 'expense'),
  ('Health', 'expense'), ('Fees & interest', 'expense'), ('Other expense', 'expense')
) AS c(name, type) ON CONFLICT DO NOTHING;
