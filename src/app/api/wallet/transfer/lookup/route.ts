import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const rawCode = searchParams.get("code")?.trim().toUpperCase() ?? "";

  if (!rawCode || rawCode.length < 3) {
    return NextResponse.json(
      { error: "Veuillez saisir le code personnel (matricule) du destinataire." },
      { status: 400 },
    );
  }

  const recipient = await prisma.user.findFirst({
    where: {
      memberCode: { equals: rawCode, mode: "insensitive" },
    },
    select: {
      id: true,
      name: true,
      memberCode: true,
      avatar: true,
      isBanned: true,
    },
  });

  if (!recipient) {
    return NextResponse.json(
      { error: `Aucun membre trouvé avec le code « ${rawCode} ».` },
      { status: 404 },
    );
  }

  if (recipient.isBanned) {
    return NextResponse.json(
      { error: "Ce compte destinataire n'est pas actif." },
      { status: 400 },
    );
  }

  if (recipient.id === session.user.id) {
    return NextResponse.json(
      { error: "Vous ne pouvez pas effectuer un transfert vers votre propre portefeuille." },
      { status: 400 },
    );
  }

  return NextResponse.json({
    recipient: {
      id: recipient.id,
      name: recipient.name,
      memberCode: recipient.memberCode,
      avatar: recipient.avatar,
    },
  });
}
