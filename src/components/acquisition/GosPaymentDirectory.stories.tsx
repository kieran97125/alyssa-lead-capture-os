import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { GosPaymentDirectory } from "./GosPaymentDirectory";
import { gosPaymentDirectoryFixture } from "@/app/e2e/acquisition-management/gosPaymentDirectoryFixture";

const meta = { title: "Acquisition/GosPaymentDirectory", component: GosPaymentDirectory, args: gosPaymentDirectoryFixture } satisfies Meta<typeof GosPaymentDirectory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const PaymentLinks: Story = {};
export const PartnerReadUnavailable: Story = {
  args: { directory: { ...gosPaymentDirectoryFixture.directory, partners: [] }, partnerDataAvailable: false },
};
