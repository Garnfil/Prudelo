CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" varchar(80) NOT NULL,
	"type" varchar(20) NOT NULL,
	"currency" varchar(3) DEFAULT 'PHP' NOT NULL,
	"opening_balance_centavos" bigint NOT NULL,
	"opening_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_type_valid" CHECK ("accounts"."type" IN ('asset', 'liability')),
	CONSTRAINT "account_currency_php" CHECK ("accounts"."currency" = 'PHP'),
	CONSTRAINT "opening_balance_safe" CHECK ("accounts"."opening_balance_centavos" BETWEEN -9000000000000 AND 9000000000000),
	CONSTRAINT "liability_not_positive" CHECK ("accounts"."type" <> 'liability' OR "accounts"."opening_balance_centavos" <= 0)
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"sid" varchar PRIMARY KEY NOT NULL,
	"sess" json NOT NULL,
	"expire" timestamp (6) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"google_subject" varchar(255) NOT NULL,
	"email" varchar(320) NOT NULL,
	"display_name" varchar(120) NOT NULL,
	"timezone" varchar(100) DEFAULT 'Asia/Manila' NOT NULL,
	"import_start_date" date,
	"weekly_limit_centavos" bigint,
	"setup_completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_google_subject_unique" UNIQUE("google_subject"),
	CONSTRAINT "weekly_limit_valid" CHECK ("users"."weekly_limit_centavos" BETWEEN 0 AND 9000000000000)
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_owner_name_unique" ON "accounts" USING btree ("user_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_owner_id_unique" ON "accounts" USING btree ("user_id","id");--> statement-breakpoint
CREATE INDEX "sessions_expire_idx" ON "sessions" USING btree ("expire");