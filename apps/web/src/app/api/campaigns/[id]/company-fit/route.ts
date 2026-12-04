import { proxyQualificationAction } from "@/lib/qualification-proxy";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return proxyQualificationAction(request, id, "company-fit");
}
