import { DocumentView } from "@/components/DocumentView";

export default async function DocumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ v?: string }>;
}) {
  const { id } = await params;
  const { v } = await searchParams;
  const versionNumber = v && /^\d+$/.test(v) ? Number(v) : undefined;
  return <DocumentView id={id} versionNumber={versionNumber} />;
}
