namespace CleanArchitecture.Application.Common;

public static class CacheKeys
{
    public static string GetAllProducts => "GetAllProducts";
    public static string GetProductById(Guid id) => $"GetProductById:{id}";
}
