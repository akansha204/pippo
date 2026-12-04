import { NextResponse } from "next/server";

type QualificationStage = "company-fit" | "title-fit";

export async function proxyQualificationAction(
  request: Request,
  campaignId: string,
  stage: QualificationStage,
) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    return NextResponse.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  }

  const token = stage === "company-fit"
    ? process.env.COMPANY_FIT_ACTION_TOKEN
    : process.env.TITLE_FIT_ACTION_TOKEN ?? process.env.COMPANY_FIT_ACTION_TOKEN;
  const apiUrl = process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
  if (!token) {
    return NextResponse.json({ error: "Qualification actions are not configured on the web server." }, { status: 503 });
  }

  try {
    const upstream = await fetch(`${apiUrl.replace(/\/$/, "")}/api/campaigns/${encodeURIComponent(campaignId)}/${stage}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return NextResponse.json({ error: "The qualification API could not be reached." }, { status: 502 });
  }
}
